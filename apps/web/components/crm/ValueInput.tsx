'use client';

import { fieldBase, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import type { CompanyValue, FieldDef, ValueType } from '@/lib/automation';
import { fromIstInput, toIstInput } from '@/lib/tasks';

/** `company`: one of the company's variables or constants, offered only where its type fits. */
export interface Token { value: string; label: string; company?: { type: ValueType; multiple: boolean } }
const isToken = (v: unknown): v is string => typeof v === 'string' && /^\{\{[^}]*\}\}$/.test(v.trim());

export const valueTokens = (values: CompanyValue[]): Token[] =>
  values.map((v) => ({ value: `{{${v.kind}.${v.id}}}`, label: `${v.kind === 'constant' ? 'Constant' : 'Company variable'}: ${v.name}`, company: { type: v.type, multiple: v.multiple } }));

const TAKES: Record<string, ValueType[]> = { number: ['number', 'integer'], money: ['money'], date: ['date', 'datetime'], datetime: ['date', 'datetime'], person: ['person'], bool: ['bool'] };
/** The tokens a field can take. Text takes any, in words. */
export const fitting = (tokens: Token[], fieldType: string): Token[] => tokens.filter((t) => !t.company || (TAKES[fieldType]?.includes(t.company.type) ?? true));

/** A caption over several controls. Not a <label>: that would send every click to the first of them. */
export function Captioned({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-sm font-medium text-ink-700">{label}</span>
      {children}
    </div>
  );
}

/** Puts "{{…}}" into a setting: the value is read from the record when the rule or block runs. */
export function TokenPicker({ label, tokens, onPick, className }: { label: string; tokens: Token[]; onPick: (token: string) => void; className?: string }) {
  if (!tokens.length) return null;
  return (
    <select className={cn(fieldBase, 'w-36 text-ink-500', className)} aria-label={`Insert a value into ${label}`} value="" onChange={(e) => e.target.value && onPick(e.target.value)}>
      <option value="">Insert value…</option>
      {tokens.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
    </select>
  );
}

/** What the ids of variables and constants inside a text stand for, in words. */
function TextReadsAs({ text, tokens }: { text: string; tokens: Token[] }) {
  if (!/\{\{(variable|constant)\./.test(text)) return null;
  const shown = text.replace(/\{\{[^}]*\}\}/g, (t) => `[${tokens.find((x) => x.value === t)?.label ?? (/^\{\{(variable|constant)\./.test(t) ? 'A deleted variable or constant' : t.slice(2, -2))}]`);
  return <p className="break-words text-sm text-ink-500">Reads as: {shown}</p>;
}

/** Text that may hold "{{…}}" anywhere in it. */
export function TextWithTokens({ label, value, tokens, multiline, placeholder, onChange }: { label: string; value: unknown; tokens?: Token[]; multiline?: boolean; placeholder?: string; onChange: (v: string) => void }) {
  const text = value === null || value === undefined ? '' : String(value);
  const insert = tokens && <TokenPicker label={label} tokens={tokens} onPick={(t) => onChange(`${text}${t}`)} />;
  if (multiline) {
    return (
      <div className="flex flex-col items-start gap-1">
        <textarea aria-label={label} className="min-h-20 w-full rounded-md border border-line bg-surface px-3 py-2 text-base focus-visible:outline-none focus-visible:ring" value={text} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
        {tokens && <TextReadsAs text={text} tokens={tokens} />}
        {insert}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex min-w-0 gap-2">
        <input aria-label={label} className={cn(fieldBase, 'min-w-0 flex-1')} value={text} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
        {insert}
      </div>
      {tokens && <TextReadsAs text={text} tokens={tokens} />}
    </div>
  );
}

/**
 * The right input for a catalogue field, built in or custom: choices, people and stages by name, amounts in rupees (kept in paise), dates
 * from a calendar. `tokens` also lets the value come from the record. `many` picks several choices, for "is one of". `whole`: a token is
 * the whole value, never a part of a text (conditions compare with one).
 */
export function ValueInput({ field, label, value, tokens: given, many, whole, className, onChange }: { field: FieldDef; label?: string; value: unknown; tokens?: Token[]; many?: boolean; whole?: boolean; className?: string; onChange: (v: unknown) => void }) {
  const name = label ?? field.label;
  const tokens = given && fitting(given, field.type);
  if (tokens && isToken(value) && (whole || field.type !== 'text')) {
    return (
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span className="min-w-0 flex-1 truncate rounded-md bg-surface-muted px-3 py-2 text-sm">{given?.find((t) => t.value === value)?.label ?? (/^\{\{(variable|constant)\./.test(value) ? 'A deleted variable or constant' : value)}</span>
        <button type="button" className="shrink-0 text-sm text-primary hover:underline" onClick={() => onChange('')}>Type a value</button>
      </div>
    );
  }
  if (tokens && field.type === 'text' && !whole) return <TextWithTokens label={name} value={value} tokens={tokens} onChange={onChange} />;
  const input = plain(field, name, value, many, className ?? 'min-w-0 flex-1', onChange);
  if (!tokens) return input;
  return (
    <div className="flex min-w-0 flex-1 items-start gap-2">
      {input}
      <TokenPicker label={name} tokens={tokens} onPick={onChange} />
    </div>
  );
}

/** Several values of one kind, each in its own input: for a variable that holds many. */
export function ManyValues({ field, label, value, tokens, onChange }: { field: FieldDef; label: string; value: unknown; tokens?: Token[]; onChange: (v: unknown[]) => void }) {
  const list = Array.isArray(value) ? (value as unknown[]) : value === null || value === undefined || value === '' ? [] : [value];
  if (field.options && !tokens?.length) return <ValueInput field={field} label={label} many value={list} className="w-full" onChange={(v) => onChange(v as unknown[])} />;
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      {!list.length && <p className="text-sm text-ink-500">No values yet.</p>}
      {list.map((v, i) => (
        <div key={i} className="flex items-start gap-2">
          <ValueInput field={field} label={`${label} ${i + 1}`} value={v} tokens={tokens} onChange={(n) => onChange(list.map((x, j) => (j === i ? n : x)))} />
          <button type="button" className="h-9 shrink-0 rounded px-2 text-sm text-ink-600 hover:bg-surface-muted" aria-label={`Remove ${label} ${i + 1}`} onClick={() => onChange(list.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <button type="button" className="self-start text-sm text-primary hover:underline" onClick={() => onChange([...list, ''])}>+ Add a value</button>
    </div>
  );
}

function plain(field: FieldDef, name: string, value: unknown, many: boolean | undefined, size: string, onChange: (v: unknown) => void) {
  const text = value === null || value === undefined ? '' : String(value);
  const options = field.options;
  if (options && many) {
    const list = Array.isArray(value) ? (value as string[]) : text ? text.split(',').map((x) => x.trim()) : [];
    const gone = list.filter((x) => !options.some((o) => o.id === x));
    const toggle = (id: string) => onChange(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
    return (
      <div role="group" aria-label={name} className={cn('flex max-h-32 flex-col gap-1 overflow-y-auto rounded-md border border-line bg-surface p-2', size)}>
        {[...options, ...gone.map((id) => ({ id, name: 'A removed choice' }))].map((o) => (
          <label key={o.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={list.includes(o.id)} onChange={() => toggle(o.id)} /> {o.name}
          </label>
        ))}
        {!options.length && <span className="text-sm text-ink-500">Nothing to choose from yet.</span>}
      </div>
    );
  }
  if (options) {
    return (
      <select className={cn(fieldBase, size)} aria-label={name} value={text} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose…</option>
        {text && !options.some((o) => o.id === text) && <option value={text}>A removed choice</option>}
        {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
    );
  }
  switch (field.type) {
    case 'bool':
      return (
        <select className={cn(fieldBase, size)} aria-label={name} value={text} onChange={(e) => onChange(e.target.value === '' ? '' : e.target.value === 'true')}>
          <option value="">Choose…</option>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </select>
      );
    case 'money':
      return <input type="number" min={0} step="0.01" className={cn(fieldBase, size)} aria-label={`${name} (₹)`} placeholder="₹" value={text === '' || Number.isNaN(Number(text)) ? '' : Number(text) / 100} onChange={(e) => onChange(e.target.value === '' ? '' : Math.round(Number(e.target.value) * 100))} />;
    case 'operand':
    case 'number':
      if (!many) return <input type="number" step="any" className={cn(fieldBase, size)} aria-label={name} value={text} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />;
      break;
    case 'date':
      if (!many) return <input type="date" className={cn(fieldBase, size)} aria-label={name} value={text.slice(0, 10)} onChange={(e) => onChange(e.target.value)} />;
      break;
    case 'datetime':
      return <input type="datetime-local" className={cn(fieldBase, size)} aria-label={`${name} (IST)`} value={Number.isNaN(Date.parse(text)) ? '' : toIstInput(text)} onChange={(e) => onChange(fromIstInput(e.target.value) ?? '')} />;
    case 'time':
      return <input type="time" className={cn(fieldBase, size)} aria-label={`${name} (IST)`} value={text} onChange={(e) => onChange(e.target.value)} />;
  }
  const shown = many && Array.isArray(value) ? value.join(', ') : text;
  return <input className={cn(size === 'w-full' ? fieldClass : cn(fieldBase, size))} aria-label={name} placeholder={many ? 'One, two, three' : ''} value={shown} onChange={(e) => onChange(e.target.value)} />;
}
