'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Labeled, Modal, Skeleton, StatusChip, Tabs, fieldClass, confirmAction } from '@/components/ui';
import { AskAdmin } from '@/components/crm/AskAdmin';
import { ConditionsInput } from '@/components/crm/ConditionsInput';
import { recordTokens, withChoices } from '@/components/crm/RuleSettings';
import { valueTokens } from '@/components/crm/ValueInput';
import { RunStory } from '@/components/crm/RunSteps';
import { hasRight, useAccess, type Entity } from '@/lib/access';
import { api, ApiError } from '@/lib/api';
import { istTime, usableValues, type Catalogue as RuleCatalogue, type Condition, type FieldDef } from '@/lib/automation';
import { ENTITIES, RUN_STATE, recordHref, type Catalogue, type RunDetail, type Step, type Workflow, type WorkflowEntity, type WorkflowRun, type WorkflowState } from '@/lib/workflows';
import { ErrorState, StateBox } from '../tasks/task-ui';
import { BlockList } from './block-list';
import { StatesEditor, exampleStates, statesToSave } from './states-editor';

const WORKFLOW_LIMIT = 50;
type View = 'workflows' | 'runs';

/**
 * Workflows (CRM-46): a designer for step-by-step and state-based workflows on leads, deals, contacts, companies, quotes and invoices. Built from the
 * same six states every screen needs: first use (no workflows at all), no results (none for this record type), loading,
 * error, no access, and limit reached.
 */
export function WorkflowsView() {
  const access = useAccess();
  // Building needs the automation right, for everything or for one kind of record; the server checks each save again.
  const mayBuild = hasRight(access, 'automation') || (!!access && ENTITIES.some((e) => (access.levels[e.id as Entity]?.automation ?? 'none') !== 'none'));
  const [view, setView] = useState<View>('workflows');
  const [entity, setEntity] = useState<WorkflowEntity | 'all'>('all');
  const [cat, setCat] = useState<Catalogue | null>(null);
  const [rules, setRules] = useState<RuleCatalogue | null>(null);
  const [all, setAll] = useState<Workflow[] | null>(null);
  const [runs, setRuns] = useState<WorkflowRun[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [runsError, setRunsError] = useState<unknown>(null);
  const [editing, setEditing] = useState<Workflow | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const [c, r, list] = await Promise.all([api<Catalogue>('/workflows/catalogue'), api<RuleCatalogue>('/automation/catalogue'), api<Workflow[]>('/workflows')]);
      setCat(c);
      setRules(r);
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
      setRunsError(null);
    } catch (err) {
      setRunsError(err);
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
  if (!all || !cat || !rules) return <WorkflowsSkeleton />;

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
            {mayBuild && <div className="flex items-center gap-2">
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
            </div>}
          </div>

          {all.length >= WORKFLOW_LIMIT && (
            <StateBox title="Limit reached">You have built {WORKFLOW_LIMIT} workflows, the most a company may have. Delete one to make room for another.</StateBox>
          )}
          {notice && <p className="rounded-md border border-line bg-surface-subtle px-3 py-2 text-sm text-ink-700">{notice}</p>}

          {all.length === 0 && !mayBuild ? (
            <StateBox title="No workflows yet">Your role does not let you build workflows. Ask <AskAdmin /> if you need one.</StateBox>
          ) : all.length === 0 ? (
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
                      {w.kind === 'states' && <span className="text-sm text-ink-500">· {w.states.length} states</span>}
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

      {view === 'runs' && <RunsPanel runs={runs} error={runsError} onRetry={loadRuns} />}

      {editing && (
        <WorkflowEditor
          catalogue={cat}
          ruleCatalogue={rules}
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
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-base">
        <thead>
          <tr className="border-b border-line text-left text-sm text-ink-500">
            <th scope="col" className="py-2 pr-4">Workflow</th>
            <th scope="col" className="py-2 pr-4">Record</th>
            <th scope="col" className="py-2 pr-4">Status</th>
            <th scope="col" className="py-2 pr-4">Started</th>
            <th scope="col" className="py-2"><span className="sr-only">Details</span></th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => <RunRow key={r.id} run={r} />)}
        </tbody>
      </table>
    </div>
  );
}

/** One run, and on request what each of its blocks did. */
function RunRow({ run: r }: { run: WorkflowRun }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    setError(null);
    try {
      setDetail(await api<RunDetail>(`/workflows/runs/${r.id}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : '');
    }
  };
  const toggle = () => {
    setOpen(!open);
    // Read again each time: a run under way has moved on since.
    if (!open) void load();
  };
  return (
    <>
      <tr className={open ? undefined : 'border-b border-line'}>
        <td className="py-2 pr-4">{r.workflow_name}</td>
        <td className="py-2 pr-4">
          {/* No name: the record was deleted, or is one this person cannot open. */}
          {r.entity && r.record_id && r.record_name ? <Link href={recordHref(r.entity, r.record_id)} className="text-primary hover:underline">{r.record_name}</Link> : <span className="text-ink-500">Deleted or private</span>}
          <span className="ml-2 text-sm capitalize text-ink-500">{r.entity}</span>
        </td>
        <td className="py-2 pr-4">
          <StatusChip tone={RUN_STATE[r.status].tone}>{RUN_STATE[r.status].label}</StatusChip>
          {r.state_name && <span className="ml-2 text-sm text-ink-700">{r.state_name}</span>}
          {r.waiting_on && <span className="ml-2 text-sm text-ink-700">Waiting on “{r.waiting_on}”</span>}
          {r.stop_reason && <span className="ml-2 text-sm text-ink-500">{r.stop_reason}</span>}
        </td>
        <td className="whitespace-nowrap py-2 pr-4 text-sm text-ink-500">{istTime(r.started_at)}</td>
        <td className="py-2 text-right">
          <button type="button" className="whitespace-nowrap text-sm text-primary hover:underline" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} what ${r.workflow_name} did${r.record_name ? ` on ${r.record_name}` : ''}, ${istTime(r.started_at)}`} onClick={toggle}>
            {open ? 'Hide' : 'What it did'}
          </button>
        </td>
      </tr>
      {open && (
        <tr className="border-b border-line">
          <td colSpan={5} className="pb-3">
            <div className="rounded-md border border-line bg-surface-subtle p-3">
              {error !== null ? (
                <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger-text">
                  We couldn&apos;t load this run. {error}
                  <Button size="sm" onClick={() => void load()}>Try again</Button>
                </div>
              ) : !detail ? (
                <p role="status" className="text-sm text-ink-500">Loading what it did…</p>
              ) : (
                <>
                  {!detail.seen && <p className="mb-2 text-sm text-ink-500">The record was deleted, or your role does not let you see it, so what the blocks said about it is left out.</p>}
                  <RunStory runId={r.id} steps={detail.steps} />
                </>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

const KINDS: { id: Workflow['kind']; label: string; hint: string }[] = [
  { id: 'sequential', label: 'Step by step', hint: 'Blocks run from top to bottom, once.' },
  { id: 'states', label: 'By states', hint: 'A record waits in a state until someone presses a button or time runs out. It can go back.' },
];

/** Create or edit a workflow: its name, when it starts, its start conditions, and its ordered blocks or its states. */
function WorkflowEditor({
  catalogue,
  ruleCatalogue,
  workflow,
  defaultEntity,
  onClose,
  onSaved,
}: {
  catalogue: Catalogue;
  ruleCatalogue: RuleCatalogue;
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
  const [conditions, setConditions] = useState<Condition[][]>(workflow?.start_conditions ?? []);
  // Chosen when it is built; a saved workflow keeps its kind.
  const [kind, setKind] = useState<Workflow['kind']>(workflow?.kind ?? 'sequential');
  const [steps, setSteps] = useState<Step[]>(workflow?.steps ?? []);
  const [states, setStates] = useState<WorkflowState[]>(() => (workflow ? workflow.states : exampleStates()));
  const [enabled, setEnabled] = useState(workflow?.enabled ?? true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const fieldsOf = useMemo(() => Object.fromEntries(Object.entries(catalogue.fields).map(([k, f]) => [k, withChoices(f, catalogue.people)])) as Record<WorkflowEntity, FieldDef[]>, [catalogue]);
  const fields = fieldsOf[entity];
  // What a block can read: the record, the people around it, who started the run, and variables set by any block.
  const variables = [...new Set((kind === 'states' ? states.flatMap((s) => s.steps) : steps).filter((s) => s.type === 'set_variable' && s.settings.key).map((s) => String(s.settings.key)))];
  const companyValues = valueTokens(usableValues(ruleCatalogue.values, entity));
  const tokens = [...companyValues, ...recordTokens(fields), { value: '{{actor.name}}', label: 'Who started it: name' }, ...variables.map((k) => ({ value: `{{var.${k}}}`, label: `Variable: ${k}` }))];

  const context = { entity, fieldsOf, tokens, operators: catalogue.operators, people: catalogue.people, rules: catalogue.rules.filter((r) => r.entities.includes(entity)), ruleCatalogue, loopMax: catalogue.loop_blocks_max };
  // A field that starts it and is gone (removed, private to someone else, or another company's) stays in the list, to be unticked.
  const lostStarts = startFields.filter((k) => !fields.some((f) => f.key === k)).map((key) => ({ key, label: 'A removed or private field' }));
  const lacks = !name.trim() ? 'Give the workflow a name to save it.' : kind === 'states' ? (states.length ? '' : 'Add at least one state to save it.') : steps.length ? '' : 'Add at least one block to save it.';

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
        start_conditions: conditions,
        kind,
        steps: kind === 'states' ? [] : steps,
        states: kind === 'states' ? statesToSave(states) : [],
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
      {!workflow && (
        <fieldset className="grid grid-cols-1 gap-2 md:grid-cols-2">
          <legend className="mb-1 text-sm font-medium text-ink-700">How it runs</legend>
          {KINDS.map((k) => (
            <label key={k.id} className={`flex cursor-pointer items-start gap-2 rounded-lg border p-3 ${kind === k.id ? 'border-primary bg-surface-subtle' : 'border-line'}`}>
              <input type="radio" name="workflow-kind" className="mt-1" checked={kind === k.id} onChange={() => setKind(k.id)} />
              <span className="flex flex-col">
                <span className="text-base font-medium text-ink">{k.label}</span>
                <span className="text-sm text-ink-500">{k.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Labeled label="Record type">
          <select className={fieldClass} value={entity} onChange={(e) => {
              // Another kind of record has other fields.
              setEntity(e.target.value as WorkflowEntity);
              setStartFields([]);
              setConditions([]);
            }} disabled={!!workflow}>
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
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-medium text-ink-700">Only when one of these changes (none ticked: any field)</legend>
          <div className="flex max-h-40 flex-wrap gap-x-4 gap-y-2 overflow-y-auto rounded-md border border-line p-2">
            {[...lostStarts, ...fields].map((f) => (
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
        </fieldset>
      )}

      {startMode !== 'manual' && (
        <>
          <ConditionsInput legend="Starts only if" none="No conditions: it always starts." fields={fields} tokens={companyValues} operators={catalogue.operators} value={conditions} onChange={setConditions} />
          <p className="text-sm text-ink-500">{startMode === 'change' ? 'Changes it makes itself do not start it again.' : 'Records it adds itself do not start it again, unless it waited or asked someone first.'}</p>
        </>
      )}

      {kind === 'states' ? (
        <StatesEditor states={states} types={catalogue.step_types} context={context} onChange={setStates} />
      ) : (
        <div className="border-t border-line pt-3">
          <BlockList title="Blocks" empty="No blocks yet. Add one above: a task, a notification, a wait, and the rest." types={catalogue.step_types} steps={steps} onChange={setSteps} context={context} />
        </div>
      )}

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        Turned on
      </label>

      {err && <p role="alert" className="text-sm text-danger-text">{err}</p>}
      <div className="flex justify-end gap-2 border-t border-line pt-3">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        {/* A greyed-out button must say what is missing. */}
        {lacks && <span className="mr-auto self-center text-sm text-ink-500">{lacks}</span>}
        <Button variant="primary" onClick={save} loading={saving} disabled={!!lacks}>
          Save workflow
        </Button>
      </div>
    </Modal>
  );
}
