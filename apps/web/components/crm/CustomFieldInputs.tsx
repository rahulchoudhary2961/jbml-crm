'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { cn } from '@/components/ui/cn';
import { ACTIVE_OPTION, usePicker } from './use-picker';
import { api } from '@/lib/api';
import { isRequired, TARGET_LABEL, useCustomFields, type CustomEntity, type CustomField } from '@/lib/custom-fields';
import { fromIstInput, toIstInput, type Person } from '@/lib/tasks';

const control = 'h-9 w-full rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';

/** The people a person field can pick; loaded only when a form has such a field. */
function usePeople(needed: boolean) {
  const [people, setPeople] = useState<Person[]>([]);
  useEffect(() => {
    if (!needed) return;
    api<{ people: Person[] }>('/people')
      .then((d) => setPeople(d.people))
      .catch(() => setPeople([]));
  }, [needed]);
  return people;
}

/** Choose a contact, company, deal or lead for a link-to-record field. */
function RecordInput({ field, value, onChange, id }: { field: CustomField; value: string; onChange: (v: string | null) => void; id: string }) {
  const target = field.config.target ?? 'contact';
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<{ id: string; name: string; detail: string | null }[] | null>(null);
  const [name, setName] = useState('');
  const [foundFor, setFoundFor] = useState<string | null>(null);
  const picker = usePicker({ open, setOpen, ready: foundFor === q.trim() });
  useEffect(() => {
    if (!value) return;
    api<Record<string, string>>(`/custom-fields/record-names?target=${target}&ids=${value}`)
      .then((n) => setName(n[value] ?? ''))
      .catch(() => setName(''));
  }, [value, target]);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      api<{ results: { id: string; name: string; detail: string | null }[] }>(`/custom-fields/record-search?target=${target}&q=${encodeURIComponent(q.trim())}`)
        .then((r) => {
          setResults(r.results);
          setFoundFor(q.trim());
        })
        .catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q, open, target]);
  return (
    <div className="relative flex flex-col gap-1">
      {value && (
        <span className="inline-flex w-fit items-center gap-1 rounded-full border border-line bg-surface-subtle px-3 py-1 text-sm">
          {name || '…'}
          <button type="button" aria-label={`Remove ${field.label}`} className="px-1 text-ink-500 hover:text-ink" onClick={() => onChange(null)}>
            ×
          </button>
        </span>
      )}
      <input
        id={id}
        {...picker.input}
        aria-label={`Find a ${TARGET_LABEL[target].toLowerCase()} for ${field.label}`}
        className={control}
        placeholder={value ? `Change the ${TARGET_LABEL[target].toLowerCase()}…` : `Find a ${TARGET_LABEL[target].toLowerCase()}`}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          picker.typed();
        }}
      />
      {open && (
        <div {...picker.list} className="absolute left-0 right-0 top-full z-20 mt-1 max-h-60 overflow-auto rounded-md border border-line bg-surface p-1 shadow-sm">
          {!results && <p className="p-2 text-sm text-ink-500">Searching…</p>}
          {results && results.length === 0 && <p className="p-2 text-sm text-ink-500">{q.trim() ? `No ${TARGET_LABEL[target].toLowerCase()} matches “${q.trim()}”.` : `No ${TARGET_LABEL[target].toLowerCase()}s yet.`}</p>}
          {results?.map((r, i) => (
            <button
              key={r.id}
              type="button"
              {...picker.option(i, r.id === value)}
              className={cn('block w-full rounded px-2 py-2 text-left hover:bg-surface-subtle', ACTIVE_OPTION)}
              onClick={() => {
                onChange(r.id);
                setName(r.name);
                setQ('');
                setOpen(false);
              }}
            >
              <span className="text-base">{r.name}</span>
              {r.detail && <span className="text-sm text-ink-500"> · {r.detail}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Input({ field, value, onChange, people, id }: { field: CustomField; value: unknown; onChange: (v: unknown) => void; people: Person[]; id: string }) {
  switch (field.type) {
    case 'number':
      return <input id={id} inputMode="decimal" className={control} value={value === undefined || value === null ? '' : String(value)} onChange={(e) => onChange(e.target.value)} />;
    case 'money':
      // A saved value is in paise; what is typed is rupees, and the server reads it that way.
      return <input id={id} inputMode="decimal" className={control} placeholder="1,50,000" value={typeof value === 'number' ? String(value / 100) : ((value as string | undefined) ?? '')} onChange={(e) => onChange(e.target.value)} />;
    case 'date':
      return <input id={id} type="date" className={control} value={(value as string | undefined) ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'datetime':
      return <input id={id} type="datetime-local" className={control} value={toIstInput((value as string | undefined) ?? null)} onChange={(e) => onChange(fromIstInput(e.target.value))} />;
    case 'boolean':
      return (
        <select id={id} className={control} value={value === true ? 'yes' : value === false ? 'no' : ''} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value === 'yes')}>
          <option value="">Not set</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
      );
    case 'list':
      return (
        <select id={id} className={control} value={(value as string | undefined) ?? ''} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">Not set</option>
          {field.options.map((o) => (
            <option key={o.code} value={o.code}>
              {o.label}
            </option>
          ))}
        </select>
      );
    case 'multilist': {
      const chosen = (value as string[] | undefined) ?? [];
      return (
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {field.options.map((o) => (
            <label key={o.code} className="flex items-center gap-1 text-base">
              <input type="checkbox" checked={chosen.includes(o.code)} onChange={(e) => onChange(e.target.checked ? [...chosen, o.code] : chosen.filter((c) => c !== o.code))} />
              {o.label}
            </label>
          ))}
        </div>
      );
    }
    case 'person':
      return (
        <select id={id} className={control} value={(value as string | undefined) ?? ''} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">Not set</option>
          {people.filter((p) => p.status !== 'deactivated' || p.id === value).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      );
    case 'record':
      return <RecordInput id={id} field={field} value={(value as string | undefined) ?? ''} onChange={onChange} />;
    case 'address':
      return <textarea id={id} className="min-h-16 w-full rounded-md border border-line bg-surface px-3 py-2 text-base" value={(value as string | undefined) ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'url':
      return <input id={id} className={control} placeholder="example.in" value={(value as string | undefined) ?? ''} onChange={(e) => onChange(e.target.value)} />;
    default:
      return <input id={id} className={control} value={(value as string | undefined) ?? ''} onChange={(e) => onChange(e.target.value)} />;
  }
}

/**
 * Each custom field as a labelled input by field code, for forms that arrange their fields by layout (ADM-13). Fields that are
 * required on every save are listed in `mustShow`: a layout cannot hide them.
 */
export function useCustomFieldNodes(
  entity: CustomEntity,
  values: Record<string, unknown>,
  onChange: (v: Record<string, unknown>) => void,
  stageKey?: string | null
): { nodes: Record<string, { node: React.ReactNode; wide?: boolean }>; mustShow: string[] } {
  const fields = useCustomFields(entity);
  const base = useId();
  const people = usePeople(!!fields?.some((f) => f.type === 'person'));
  const nodes: Record<string, { node: React.ReactNode; wide?: boolean }> = {};
  for (const f of fields ?? []) {
    const id = `${base}-${f.code}`;
    nodes[f.code] = {
      wide: f.type === 'address' || f.type === 'multilist',
      node: (
        <div className="flex flex-col gap-1">
          <label htmlFor={id} className="text-sm font-medium text-ink-700">
            {f.label}
            {isRequired(f, stageKey) && <span aria-label="required" className="text-danger-text"> *</span>}
          </label>
          <Input field={f} id={id} value={values[f.code]} people={people} onChange={(v) => onChange({ ...values, [f.code]: v })} />
          {f.tooltip && <p className="text-xs text-ink-500">{f.tooltip}</p>}
        </div>
      ),
    };
  }
  return { nodes, mustShow: (fields ?? []).filter((f) => f.required_stages.includes('*')).map((f) => f.code) };
}

/**
 * The company's custom fields (ADM-13) as form inputs for one kind of record. Values are kept by field code. Fields that
 * are required on every save or at `stageKey` are marked. Renders nothing while loading or when there are no fields.
 */
export function CustomFieldInputs({
  entity,
  values,
  onChange,
  stageKey,
  heading = 'Custom fields',
}: {
  entity: CustomEntity;
  values: Record<string, unknown>;
  onChange: (v: Record<string, unknown>) => void;
  stageKey?: string | null;
  heading?: string | null;
}) {
  const fields = useCustomFields(entity);
  const base = useId();
  const people = usePeople(!!fields?.some((f) => f.type === 'person'));
  const sorted = useMemo(() => fields ?? [], [fields]);
  if (sorted.length === 0) return null;
  return (
    <fieldset className="flex flex-col gap-3 rounded-lg border border-line p-3">
      {heading && <legend className="px-1 text-sm font-medium text-ink-700">{heading}</legend>}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {sorted.map((f) => {
          const id = `${base}-${f.code}`;
          const wide = f.type === 'address' || f.type === 'multilist';
          return (
            <div key={f.code} className={cn('flex flex-col gap-1', wide && 'md:col-span-2')}>
              <label htmlFor={id} className="text-sm font-medium text-ink-700">
                {f.label}
                {isRequired(f, stageKey) && <span aria-label="required" className="text-danger-text"> *</span>}
              </label>
              <Input field={f} id={id} value={values[f.code]} people={people} onChange={(v) => onChange({ ...values, [f.code]: v })} />
              {f.tooltip && <p className="text-xs text-ink-500">{f.tooltip}</p>}
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}
