'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui';
import { api } from '@/lib/api';
import type { CustomField } from '@/lib/custom-fields';
import type { Person } from '@/lib/tasks';

const control = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';
/** Field types a list can be filtered by (a link to a record has no simple filter box). */
const FILTERABLE = ['text', 'address', 'url', 'number', 'money', 'date', 'datetime', 'boolean', 'list', 'multilist', 'person'];

/** Splits "5..10" into its two ends. */
const ends = (v: string): [string, string] => {
  const [a = '', b = ''] = v.includes('..') ? v.split('..', 2) : [v, v];
  return [a, b];
};

function ValueInput({ field, value, onCommit, people }: { field: CustomField; value: string; onCommit: (v: string) => void; people: Person[] }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const [lo, hi] = ends(draft);
  switch (field.type) {
    case 'boolean':
      return (
        <select aria-label={`${field.label} filter`} className={control} value={value} onChange={(e) => onCommit(e.target.value)}>
          <option value="">Any</option>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </select>
      );
    case 'list':
    case 'multilist':
      return (
        <select aria-label={`${field.label} filter`} className={control} value={value} onChange={(e) => onCommit(e.target.value)}>
          <option value="">Any</option>
          {field.options.map((o) => (
            <option key={o.code} value={o.code}>
              {o.label}
            </option>
          ))}
        </select>
      );
    case 'person':
      return (
        <select aria-label={`${field.label} filter`} className={control} value={value} onChange={(e) => onCommit(e.target.value)}>
          <option value="">Anyone</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      );
    case 'number':
    case 'money':
    case 'date':
    case 'datetime': {
      const type = field.type === 'number' || field.type === 'money' ? 'text' : 'date';
      const join = (a: string, b: string) => (a || b ? `${a}..${b}` : '');
      return (
        <span className="flex items-center gap-1">
          <input aria-label={`${field.label} from`} type={type} inputMode={type === 'text' ? 'decimal' : undefined} placeholder={type === 'text' ? 'From' : undefined} className={control + ' w-32'} value={lo} onChange={(e) => setDraft(join(e.target.value, hi))} onBlur={() => onCommit(draft)} />
          <span aria-hidden>–</span>
          <input aria-label={`${field.label} to`} type={type} inputMode={type === 'text' ? 'decimal' : undefined} placeholder={type === 'text' ? 'To' : undefined} className={control + ' w-32'} value={hi} onChange={(e) => setDraft(join(lo, e.target.value))} onBlur={() => onCommit(draft)} />
        </span>
      );
    }
    default:
      return (
        <input
          aria-label={`${field.label} filter`}
          className={control + ' w-40'}
          value={draft}
          placeholder="Contains…"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => onCommit(draft)}
          onKeyDown={(e) => e.key === 'Enter' && onCommit(draft)}
        />
      );
  }
}

/** Filters on custom fields (ADM-13): pick a field, then what to match. Active filters stay as boxes until cleared. */
export function CustomFilters({ fields, value, onChange }: { fields: CustomField[]; value: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  const usable = fields.filter((f) => FILTERABLE.includes(f.type));
  const [people, setPeople] = useState<Person[]>([]);
  const [added, setAdded] = useState<string[]>([]);
  const needPeople = usable.some((f) => f.type === 'person');
  useEffect(() => {
    if (!needPeople) return;
    api<{ people: Person[] }>('/people').then((d) => setPeople(d.people.filter((p) => p.status !== 'deactivated'))).catch(() => {});
  }, [needPeople]);
  if (usable.length === 0) return null;
  const shown = usable.filter((f) => f.code in value || added.includes(f.code));
  const set = (code: string, v: string) => {
    const next = { ...value };
    if (v) next[code] = v;
    else delete next[code];
    onChange(next);
  };
  const remove = (code: string) => {
    setAdded(added.filter((c) => c !== code));
    set(code, '');
  };
  return (
    <div className="flex flex-wrap items-end gap-3">
      {shown.map((f) => (
        <div key={f.code} className="flex flex-col gap-1">
          <span className="text-sm text-ink-500">{f.label}</span>
          <span className="flex items-center gap-1">
            <ValueInput field={f} value={value[f.code] ?? ''} onCommit={(v) => set(f.code, v)} people={people} />
            <Button size="sm" aria-label={`Stop filtering by ${f.label}`} onClick={() => remove(f.code)}>
              ×
            </Button>
          </span>
        </div>
      ))}
      <select
        aria-label="Filter by a custom field"
        className={control}
        value=""
        onChange={(e) => {
          if (e.target.value) setAdded([...added, e.target.value]);
        }}
      >
        <option value="">Filter by a custom field…</option>
        {usable.filter((f) => !shown.includes(f)).map((f) => (
          <option key={f.code} value={f.code}>
            {f.label}
          </option>
        ))}
      </select>
    </div>
  );
}
