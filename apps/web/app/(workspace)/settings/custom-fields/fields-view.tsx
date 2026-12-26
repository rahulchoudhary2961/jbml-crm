'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Modal, Labeled, StatusChip } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { ENTITY_LABEL, refreshCustomFields, TARGET_LABEL, TYPE_LABEL, type CustomEntity, type CustomField, type FieldType } from '@/lib/custom-fields';
import { isAdmin, useMe } from '@/lib/session';
import type { Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { typeEntity, useRecordTypes } from '@/lib/record-types';
import { ErrorState, StateBox } from '../../tasks/task-ui';

interface Listing {
  fields: CustomField[];
  types: FieldType[];
  max_fields: number;
}
interface StageChoice {
  key: string;
  label: string;
}

const control = 'h-9 w-full rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';
const ENTITIES = Object.keys(ENTITY_LABEL) as CustomEntity[];

/**
 * Custom fields (ADM-13), like Bitrix24's "Custom fields in CRM": add your own fields to leads, deals, contacts,
 * companies, quotes and invoices; make them required on every save or at chosen stages; limit them to chosen people.
 * Deleting a field deletes its value on every record. Only the owner and admins manage fields.
 */
/** The editor opened on ?entity= (for example a record type from its settings, CRM-47). */
export function FieldsViewFromUrl() {
  const params = useSearchParams();
  return <FieldsView initialEntity={params.get('entity') ?? undefined} />;
}

export function FieldsView({ initialEntity }: { initialEntity?: string } = {}) {
  const me = useMe();
  const admin = isAdmin(me);
  // The company's own record types (CRM-47) are kinds of record too, with their own stages.
  const recordTypes = useRecordTypes();
  const kinds: CustomEntity[] = [...ENTITIES, ...(recordTypes ?? []).map((t) => typeEntity(t.id))];
  const kindLabel = (e: CustomEntity) => ENTITY_LABEL[e as keyof typeof ENTITY_LABEL] ?? recordTypes?.find((t) => typeEntity(t.id) === e)?.name ?? 'Record type';
  const typeStages = (e: CustomEntity): StageChoice[] => recordTypes?.find((t) => typeEntity(t.id) === e)?.stages.map((s) => ({ key: s.id, label: s.name })) ?? [];
  const [data, setData] = useState<Listing | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [entity, setEntity] = useState<CustomEntity>((initialEntity as CustomEntity | undefined) ?? 'lead');
  const [editing, setEditing] = useState<CustomField | 'new' | null>(null);
  const [deleting, setDeleting] = useState<CustomField | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [stages, setStages] = useState<Record<string, StageChoice[]>>({});
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');

  const load = useCallback(() => {
    api<Listing>('/custom-fields?manage=1')
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch(setError);
  }, []);
  useEffect(() => {
    // Loading the fields when the page opens is what this effect is for.
    load();
  }, [load]);
  useEffect(() => {
    if (!admin) return;
    api<{ people: Person[] }>('/people').then((d) => setPeople(d.people)).catch(() => {});
    // Stages a field can be required at: lead stages, each deal pipeline's stages, and those of quotes and invoices (an invoice becomes paid by its payments).
    void (async () => {
      const out: Record<string, StageChoice[]> = {};
      try {
        out.lead = (await api<{ stages: { code: string; name: string }[] }>('/lead-stages')).stages.filter((s) => s.code !== 'converted').map((s) => ({ key: s.code, label: s.name }));
        const pipelines = await api<{ id: string; name: string }[]>('/deals/pipelines');
        const out2: StageChoice[] = [];
        for (const p of pipelines) {
          const full = await api<{ stages: { id: string; name: string }[] }>(`/deals/pipelines/${p.id}`);
          for (const s of full.stages) out2.push({ key: s.id, label: pipelines.length > 1 ? `${p.name}: ${s.name}` : s.name });
        }
        out.deal = out2;
        for (const kind of ['quote', 'invoice'] as const) out[kind] = (await api<{ stages: { id: string; name: string; semantic?: string }[] }>(`/document-stages?kind=${kind}`)).stages.filter((s) => kind === 'quote' || s.semantic !== 'won').map((s) => ({ key: s.id, label: s.name }));
      } catch {
        /* the dialog still works for "on every save" */
      }
      setStages(out);
    })();
  }, [admin]);

  const fields = useMemo(() => (data?.fields ?? []).filter((f) => f.entity === entity), [data, entity]);
  const max = data?.max_fields ?? 50;
  const atLimit = fields.length >= max;

  const move = async (f: CustomField, by: -1 | 1) => {
    const ids = fields.map((x) => x.id);
    const i = ids.indexOf(f.id);
    const j = i + by;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    try {
      await api('/custom-fields/order', { method: 'PUT', body: { entity, ids } });
      load();
      void refreshCustomFields(entity);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not reorder the fields');
    }
  };
  const saved = (msg: string) => {
    setEditing(null);
    setDeleting(null);
    setNotice(msg);
    setProblem('');
    load();
    void refreshCustomFields(entity);
  };

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">
          ← Settings
        </Link>
        <h1 className="text-3xl font-semibold">Custom fields</h1>
        <p className="text-base text-ink-500">Add your own fields to records. Make one required, limit it to some people, or show it only to the team that needs it.</p>
      </div>

      {error ? (
        <ErrorState error={error} what="custom fields" onRetry={load} />
      ) : !data || !me ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
          Loading the fields…
        </div>
      ) : !admin ? (
        <StateBox title="You don't have access">Only the owner or an admin can manage custom fields. You can still fill them in on any record.</StateBox>
      ) : (
        <>
          <nav aria-label="Kind of record" className="flex flex-wrap gap-1 border-b border-line">
            {kinds.map((e) => (
              <button
                key={e}
                type="button"
                aria-current={e === entity}
                onClick={() => setEntity(e)}
                className={cn('-mb-px border-b-2 px-3 py-2 text-base', e === entity ? 'border-ink font-medium' : 'border-transparent text-ink-500 hover:text-ink')}
              >
                {kindLabel(e)} <span className="text-sm text-ink-500">{data.fields.filter((f) => f.entity === e).length}</span>
              </button>
            ))}
          </nav>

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

          {fields.length === 0 ? (
            <StateBox title={`No custom fields on ${kindLabel(entity).toLowerCase()} yet`} action={<Button variant="primary" onClick={() => setEditing('new')}>Add the first field</Button>}>
              Everything you add shows on the {kindLabel(entity).toLowerCase().replace(/s$/, '')} form, in its list and in exports.
            </StateBox>
          ) : (
            <ol className="flex flex-col gap-2">
              {fields.map((f, i) => (
                <li key={f.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface p-3">
                  <div className="min-w-48 flex-1">
                    <p className="text-base font-medium">{f.label}</p>
                    <p className="text-sm text-ink-500">
                      {TYPE_LABEL[f.type]}
                      {f.type === 'record' && f.config.target ? ` · ${TARGET_LABEL[f.config.target]}` : ''}
                      {(f.type === 'list' || f.type === 'multilist') && ` · ${f.options.length} choices`}
                    </p>
                  </div>
                  {f.required_stages.includes('*') && <StatusChip tone="warning">Required</StatusChip>}
                  {!f.required_stages.includes('*') && f.required_stages.length > 0 && <StatusChip tone="warning">Required at {f.required_stages.length} stage{f.required_stages.length === 1 ? '' : 's'}</StatusChip>}
                  {f.visible_to && <StatusChip tone="info">{f.visible_to.length} {f.visible_to.length === 1 ? 'person' : 'people'} only</StatusChip>}
                  <Button size="sm" aria-label={`Move ${f.label} up`} disabled={i === 0} onClick={() => void move(f, -1)}>
                    ↑
                  </Button>
                  <Button size="sm" aria-label={`Move ${f.label} down`} disabled={i === fields.length - 1} onClick={() => void move(f, 1)}>
                    ↓
                  </Button>
                  <Button size="sm" onClick={() => setEditing(f)}>
                    Edit
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => setDeleting(f)}>
                    Delete
                  </Button>
                </li>
              ))}
            </ol>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" disabled={atLimit} onClick={() => setEditing('new')}>
              Add a field
            </Button>
            {atLimit && (
              <p role="status" className="text-sm text-ink-500">
                You have reached the limit of {max} fields on {kindLabel(entity).toLowerCase()}. Delete one to add another.
              </p>
            )}
          </div>
        </>
      )}

      {editing && <FieldDialog entity={entity} entityLabel={kindLabel(entity)} field={editing === 'new' ? null : editing} people={people} stages={stages[entity] ?? typeStages(entity)} onClose={() => setEditing(null)} onSaved={saved} />}
      {deleting && <DeleteDialog field={deleting} onClose={() => setDeleting(null)} onDeleted={saved} />}
    </div>
  );
}

function FieldDialog({
  entity,
  entityLabel,
  field,
  people,
  stages,
  onClose,
  onSaved,
}: {
  entity: CustomEntity;
  entityLabel: string;
  field: CustomField | null;
  people: Person[];
  stages: StageChoice[];
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const [label, setLabel] = useState(field?.label ?? '');
  const [type, setType] = useState<FieldType>(field?.type ?? 'text');
  const [options, setOptions] = useState<{ code?: string; label: string }[]>(field?.options.length ? field.options : [{ label: '' }, { label: '' }]);
  const [target, setTarget] = useState<'contact' | 'company' | 'deal' | 'lead'>(field?.config.target ?? 'contact');
  const [mode, setMode] = useState<'none' | 'always' | 'stages'>(field ? (field.required_stages.includes('*') ? 'always' : field.required_stages.length ? 'stages' : 'none') : 'none');
  const [reqStages, setReqStages] = useState<string[]>(field && !field.required_stages.includes('*') ? field.required_stages : []);
  const [only, setOnly] = useState<string[] | null>(field?.visible_to ?? null);
  const [tooltip, setTooltip] = useState(field?.tooltip ?? '');
  const [error, setError] = useState('');
  const [, once] = useOnce();
  const hasStages = entity === 'lead' || entity === 'deal' || entity === 'quote' || entity === 'invoice' || entity.startsWith('type:');
  const isList = type === 'list' || type === 'multilist';

  const save = async () => {
    setError('');
    const body: Record<string, unknown> = {
      label,
      required_stages: mode === 'always' ? ['*'] : mode === 'stages' ? reqStages : [],
      visible_to: only && only.length ? only : null,
      tooltip: tooltip.trim() || null,
    };
    if (isList) body.options = options.filter((o) => o.label.trim()).map((o) => ({ code: o.code, label: o.label }));
    if (!field) {
      body.entity = entity;
      body.type = type;
      if (type === 'record') body.config = { target };
    }
    try {
      await api(field ? `/custom-fields/${field.id}` : '/custom-fields', { method: field ? 'PUT' : 'POST', body });
      onSaved(field ? `“${label}” saved.` : `“${label}” added.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the field');
    }
  };

  return (
    <Modal title={field ? `Edit “${field.label}”` : `New field on ${entityLabel.toLowerCase()}`} onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); void once(save); }} className="flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Labeled label="Name">
            <input autoFocus required maxLength={60} className={control} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Site visit date" />
          </Labeled>
          <Labeled label="Type">
            <select className={control} value={type} disabled={!!field} onChange={(e) => setType(e.target.value as FieldType)}>
              {(Object.keys(TYPE_LABEL) as FieldType[]).map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABEL[t]}
                </option>
              ))}
            </select>
          </Labeled>
        </div>
        {field && <p className="text-sm text-ink-500">A field’s type cannot change. To use another type, add a new field.</p>}

        {type === 'record' && (
          <Labeled label="Links to">
            <select className={control} value={target} disabled={!!field} onChange={(e) => setTarget(e.target.value as typeof target)}>
              {(Object.keys(TARGET_LABEL) as (keyof typeof TARGET_LABEL)[]).map((t) => (
                <option key={t} value={t}>
                  {TARGET_LABEL[t]}
                </option>
              ))}
            </select>
          </Labeled>
        )}

        {isList && (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium text-ink-700">Choices</legend>
            {options.map((o, i) => (
              <div key={i} className="flex items-center gap-2">
                <input aria-label={`Choice ${i + 1}`} className={control} value={o.label} maxLength={60} onChange={(e) => setOptions(options.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
                <Button size="sm" type="button" aria-label={`Remove choice ${i + 1}`} disabled={options.length <= 1} onClick={() => setOptions(options.filter((_, j) => j !== i))}>
                  ×
                </Button>
              </div>
            ))}
            <div>
              <Button size="sm" type="button" disabled={options.length >= 100} onClick={() => setOptions([...options, { label: '' }])}>
                Add a choice
              </Button>
            </div>
            {field && <p className="text-sm text-ink-500">Renaming a choice keeps it on every record. Removing a choice clears it from the records that have it.</p>}
          </fieldset>
        )}

        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium text-ink-700">Required</legend>
          <label className="flex items-center gap-2 text-base">
            <input type="radio" name="req" checked={mode === 'none'} onChange={() => setMode('none')} /> Not required
          </label>
          <label className="flex items-center gap-2 text-base">
            <input type="radio" name="req" checked={mode === 'always'} onChange={() => setMode('always')} /> On every save
          </label>
          {mode === 'always' && <p className="ml-6 text-sm text-ink-500">Existing records without a value cannot be saved from their forms until someone fills it in.</p>}
          {hasStages && (
            <label className="flex items-center gap-2 text-base">
              <input type="radio" name="req" checked={mode === 'stages'} onChange={() => setMode('stages')} /> Only when a record reaches chosen stages
            </label>
          )}
          {mode === 'stages' && (
            <div className="ml-6 flex flex-wrap gap-x-4 gap-y-1">
              {stages.length === 0 && <p className="text-sm text-ink-500">No stages to choose from.</p>}
              {stages.map((s) => (
                <label key={s.key} className="flex items-center gap-1 text-sm">
                  <input type="checkbox" checked={reqStages.includes(s.key)} onChange={(e) => setReqStages(e.target.checked ? [...reqStages, s.key] : reqStages.filter((k) => k !== s.key))} />
                  {s.label}
                </label>
              ))}
            </div>
          )}
        </fieldset>

        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium text-ink-700">Who can see it</legend>
          <label className="flex items-center gap-2 text-base">
            <input type="radio" name="vis" checked={only === null} onChange={() => setOnly(null)} /> Everyone
          </label>
          <label className="flex items-center gap-2 text-base">
            <input type="radio" name="vis" checked={only !== null} onChange={() => setOnly(only ?? [])} /> Only these people
          </label>
          {only !== null && (
            <div className="ml-6 flex flex-wrap gap-x-4 gap-y-1">
              {people.filter((p) => p.status !== 'deactivated').map((p) => (
                <label key={p.id} className="flex items-center gap-1 text-sm">
                  <input type="checkbox" checked={only.includes(p.id)} onChange={(e) => setOnly(e.target.checked ? [...only, p.id] : only.filter((k) => k !== p.id))} />
                  {p.name}
                </label>
              ))}
            </div>
          )}
          {only !== null && <p className="ml-6 text-sm text-ink-500">Everyone else cannot see or change the field, in forms, lists, exports or the API. Add yourself if you want to see it.</p>}
        </fieldset>

        <Labeled label={`Tooltip (${tooltip.length}/250)`}>
          <input className={control} maxLength={250} value={tooltip} onChange={(e) => setTooltip(e.target.value)} placeholder="Shown under the field to explain what to enter" />
        </Labeled>

        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary">{field ? 'Save field' : 'Add field'}</Button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteDialog({ field, onClose, onDeleted }: { field: CustomField; onClose: () => void; onDeleted: (msg: string) => void }) {
  const [records, setRecords] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [, once] = useOnce();
  useEffect(() => {
    api<{ records: number }>(`/custom-fields/${field.id}/usage`)
      .then((u) => setRecords(u.records))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not check the field'));
  }, [field.id]);
  return (
    <Modal title={`Delete “${field.label}”?`} onClose={onClose}>
      <p className="text-base">
        {records === null ? 'Checking how many records use it…' : records === 0 ? 'No record has a value in this field.' : `${records} record${records === 1 ? ' has' : 's have'} a value in this field.`} Deleting the field deletes its value on every record. This cannot be undone.
      </p>
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Keep it</Button>
        <Button
          variant="danger"
          disabled={records === null}
          onClick={() =>
            void once(async () => {
              try {
                await api(`/custom-fields/${field.id}`, { method: 'DELETE' });
                onDeleted(`“${field.label}” deleted.`);
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Could not delete the field');
              }
            })
          }
        >
          Delete field
        </Button>
      </div>
    </Modal>
  );
}
