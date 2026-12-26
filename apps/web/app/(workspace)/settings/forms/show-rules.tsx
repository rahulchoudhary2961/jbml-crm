'use client';

import { Button } from '@/components/ui';
import { OP_LABEL, rulesOf, type CatalogField, type FormField, type ShowCondition, type ShowOp, type ShowRules } from '@/lib/web-forms';

const small = 'h-8 rounded-md border border-line bg-surface px-2 text-sm focus-visible:outline-none focus-visible:ring';
const MAX = 10;

/** When a field shows (CRM-01): show or hide it when all, or any, of several earlier answers fit. */
export function ShowRulesEditor({ field, before, byKey, onChange }: { field: FormField; before: FormField[]; byKey: Map<string, CatalogField>; onChange: (show: ShowRules | null) => void }) {
  if (!before.length) return <p className="text-sm text-ink-500">Always shown. A rule can only look at fields above this one.</p>;
  const r = field.show ? rulesOf(field.show) : null;
  const add = () => onChange({ ...(r ?? { action: 'show', match: 'all' }), rules: [...(r?.rules ?? []), { field: before[0].key, op: 'filled' }] });
  const set = (i: number, c: ShowCondition) => r && onChange({ ...r, rules: r.rules.map((x, j) => (j === i ? c : x)) });
  const remove = (i: number) => {
    const rules = r!.rules.filter((_, j) => j !== i);
    onChange(rules.length ? { ...r!, rules } : null);
  };
  return (
    <div role="group" aria-label={`When “${field.label}” shows`} className="flex flex-col gap-2 text-sm">
      {!r ? (
        <div className="flex flex-wrap items-center gap-2"><span>Always shown.</span><Button size="sm" onClick={add}>Add a show rule</Button></div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <select className={small} aria-label="Action" value={r.action} onChange={(e) => onChange({ ...r, action: e.target.value as 'show' | 'hide' })}><option value="show">Show</option><option value="hide">Hide</option></select>
            this field when
            <select className={small} aria-label="How many conditions" value={r.match} onChange={(e) => onChange({ ...r, match: e.target.value as 'all' | 'any' })}><option value="all">all</option><option value="any">any</option></select>
            of these are true:
          </div>
          {r.rules.map((c, i) => {
            const dep = byKey.get(c.field);
            const choices = dep?.type === 'boolean' ? [{ code: 'true', label: 'Yes' }, { code: 'false', label: 'No' }] : dep?.type === 'list' || dep?.type === 'multilist' ? dep.options : null;
            const pick = choices && (c.op === 'is' || c.op === 'is_not');
            const n = `Condition ${i + 1}`;
            return (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <select className={`${small} max-w-48`} aria-label={`${n}: field`} value={c.field} onChange={(e) => set(i, { field: e.target.value, op: 'filled' })}>
                  {before.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
                </select>
                <select className={small} aria-label={`${n}: comparison`} value={c.op}
                  onChange={(e) => { const op = e.target.value as ShowOp; set(i, op === 'filled' ? { field: c.field, op } : { field: c.field, op, value: choices && (op === 'is' || op === 'is_not') ? choices[0]?.code ?? '' : pick ? '' : c.value ?? '' }); }}>
                  {(Object.keys(OP_LABEL) as ShowOp[]).filter((o) => dep?.type !== 'boolean' || !o.includes('contain')).map((o) => <option key={o} value={o}>{OP_LABEL[o]}</option>)}
                </select>
                {pick ? (
                  <select className={small} aria-label={`${n}: value`} value={c.value ?? ''} onChange={(e) => set(i, { ...c, value: e.target.value })}>
                    {!choices.some((o) => o.code === c.value) && <option value={c.value ?? ''}>{c.value ? `${c.value} (not a choice now)` : 'Choose…'}</option>}
                    {choices.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                  </select>
                ) : c.op !== 'filled' && <input className={small} aria-label={`${n}: value`} placeholder="Value" maxLength={200} value={c.value ?? ''} onChange={(e) => set(i, { ...c, value: e.target.value })} />}
                <Button size="sm" aria-label={`Remove condition ${i + 1}`} onClick={() => remove(i)}>Remove</Button>
              </div>
            );
          })}
          {r.rules.length < MAX ? <Button size="sm" className="self-start" onClick={add}>Add a condition</Button> : <p className="text-ink-500">A field can have at most {MAX} conditions.</p>}
        </>
      )}
    </div>
  );
}
