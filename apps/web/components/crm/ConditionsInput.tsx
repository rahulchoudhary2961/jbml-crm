'use client';

import { fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import type { Condition, FieldDef } from '@/lib/automation';
import { ValueInput, type Token } from './ValueInput';

const NONE = ['empty', 'not_empty'];
const ORDER = ['gt', 'gte', 'lt', 'lte', 'between'];
const isList = (op: string) => op === 'in' || op === 'not_in';
const TIME: FieldDef = { key: '$time', label: 'Time of day (IST)', type: 'time' };

/** The comparisons that make sense for a kind of field: "is greater than" means nothing for Yes/No or a list of choices. */
function opsFor(f: FieldDef | undefined): string[] {
  if (!f) return ['eq', 'ne', ...NONE];
  if (f.type === 'time') return ['between'];
  if (f.type === 'bool') return ['eq', 'ne', ...NONE];
  if (f.options) return ['eq', 'ne', 'in', 'not_in', ...NONE];
  if (f.type === 'number') return ['eq', 'ne', 'in', 'not_in', ...ORDER, ...NONE];
  if (f.type === 'money' || f.type === 'date') return ['eq', 'ne', ...ORDER, ...NONE];
  if (f.type === 'datetime') return [...ORDER, ...NONE];
  return ['eq', 'ne', 'contains', 'not_contains', 'in', 'not_in', ...NONE];
}

/** Comparisons that take a variable holding several values. */
const TAKES_MANY = ['eq', 'ne', 'in', 'not_in', 'contains', 'not_contains'];

/** What a condition can compare with besides a typed value: the company's variables and constants, and other fields of the same kind. */
function comparable(f: FieldDef, op: string, fields: FieldDef[], tokens: Token[]): Token[] {
  if (f.type === 'time') return [];
  const kind = (t: string) => (t === 'datetime' ? 'date' : t);
  return [
    ...tokens.filter((t) => t.company && (!t.company.multiple || TAKES_MANY.includes(op))),
    ...fields.filter((x) => x.key !== f.key && x.type !== 'list' && f.type !== 'stage' && kind(x.type) === kind(f.type)).map((x) => ({ value: `{{record.${x.key}}}`, label: `Field: ${x.label}` })),
  ];
}

/**
 * Conditions on a rule or a workflow (CRM-44, CRM-46): groups joined by OR, each group's conditions joined by AND. `fields` carry their own
 * choices, so every value is picked or typed in the way its field is on the record. `tokens` holds the company's variables and constants.
 */
export function ConditionsInput({ legend = 'Conditions', none = 'None: it always runs.', fields, tokens = [], operators, value, onChange, time = true }: { legend?: string; none?: string; fields: FieldDef[]; tokens?: Token[]; operators: Record<string, string>; value: Condition[][]; onChange: (c: Condition[][]) => void; time?: boolean }) {
  const own = fields.flatMap((f) => (f.type === 'datetime' ? [f, { key: `${f.key}@time`, label: `${f.label}: time of day (IST)`, type: 'time' }] : [f]));
  const all = time ? [...own, TIME] : own;
  const set = (g: number, c: number, next: Condition | null) =>
    onChange(value.map((grp, gi) => (gi !== g ? grp : grp.flatMap((x, ci) => (ci !== c ? [x] : next ? [next] : [])))).filter((grp) => grp.length));
  const blank = (): Condition => ({ field: fields[0]?.key ?? 'name', op: opsFor(fields[0])[0], value: '' });
  const pickField = (c: Condition, key: string): Condition => {
    const ops = opsFor(all.find((f) => f.key === key));
    return { field: key, op: ops.includes(c.op) ? c.op : ops[0], value: '' };
  };
  const pickOp = (c: Condition, op: string): Condition => {
    if (NONE.includes(op)) return { field: c.field, op };
    const next: Condition = { ...c, op, value: isList(c.op) === isList(op) ? c.value ?? '' : '' };
    if (op !== 'between') delete next.value2;
    return next;
  };
  return (
    <fieldset className="flex min-w-0 flex-col gap-2 rounded-md border border-line p-3">
      <legend className="px-1 text-sm font-medium text-ink-700">{legend}</legend>
      {!value.length && <p className="text-xs text-ink-500">{none}</p>}
      {value.map((grp, g) => (
        <div key={g} className="flex flex-col gap-1">
          {g > 0 && <span className="text-xs font-semibold text-ink-500">OR</span>}
          <div className="flex flex-col gap-2 rounded-md bg-surface-subtle p-2">
            {grp.map((c, i) => {
              const f = all.find((x) => x.key === c.field);
              const ops = opsFor(f);
              // A field made private or removed since: said plainly, and kept, rather than silently shown as another field.
              const shown = f ?? { key: c.field, label: 'A removed or private field', type: 'text' };
              return (
                <div key={i} className="flex flex-col gap-1">
                  {i > 0 && <span className="text-xs font-semibold text-ink-500">AND</span>}
                  <div className="flex flex-wrap items-start gap-1">
                    <select className={cn(fieldBase, 'w-40')} aria-label="Field" value={c.field} onChange={(e) => set(g, i, pickField(c, e.target.value))}>
                      {!f && <option value={c.field}>{shown.label}</option>}
                      {all.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                    </select>
                    <select className={cn(fieldBase, 'w-36')} aria-label="Compare" value={c.op} onChange={(e) => set(g, i, pickOp(c, e.target.value))}>
                      {[...ops, ...(ops.includes(c.op) ? [] : [c.op])].map((k) => <option key={k} value={k}>{operators[k] ?? k}</option>)}
                    </select>
                    {!NONE.includes(c.op) && <div className="flex w-56 min-w-0 grow"><ValueInput whole tokens={comparable(shown, c.op, fields, tokens)} label={c.op === 'between' ? 'From' : 'Value'} field={shown} many={isList(c.op)} value={c.value} onChange={(v) => set(g, i, { ...c, value: v })} /></div>}
                    {c.op === 'between' && <div className="flex w-56 min-w-0 grow"><ValueInput whole tokens={comparable(shown, c.op, fields, tokens)} label="To" field={shown} value={c.value2} onChange={(v) => set(g, i, { ...c, value2: v })} /></div>}
                    <button type="button" aria-label="Remove condition" title="Remove condition" onClick={() => set(g, i, null)} className="h-9 rounded px-2 text-base text-ink-600 hover:bg-surface-muted">×</button>
                  </div>
                </div>
              );
            })}
            <button type="button" className="self-start text-xs text-primary hover:underline" onClick={() => onChange(value.map((x, gi) => (gi === g ? [...x, blank()] : x)))}>+ AND</button>
          </div>
        </div>
      ))}
      <button type="button" className="self-start text-sm text-primary hover:underline" onClick={() => onChange([...value, [blank()]])}>{value.length ? '+ OR group' : '+ Add a condition'}</button>
      {value.length > 0 && <p className="text-xs text-ink-500">AND is checked before OR.{time ? ' A time range sits within one day: to cross midnight, add two OR groups.' : ''}</p>}
    </fieldset>
  );
}
