'use client';

import { Labeled, fieldBase, fieldClass } from '@/components/ui';
import { SellerSetting } from './SellerSelect';
import { cn } from '@/components/ui/cn';
import { isNumeric, type AutoEntity, type Catalogue, type CompanyValue, type Def, type FieldDef, type Setting, type StageRow } from '@/lib/automation';
import { Captioned, ManyValues, TextWithTokens, ValueInput, type Token } from './ValueInput';

/** The record a rule runs on: its kind, its own fields with their choices, its stages, and the company's variables and constants usable on it. */
export interface RuleTarget { entity: AutoEntity; fields: FieldDef[]; stages: StageRow[]; values: CompanyValue[] }

/** The input for a value of this type. */
export const valueField = (v: Pick<CompanyValue, 'type' | 'name'>, people: { id: string; name: string }[]): FieldDef =>
  ({ key: 'value', label: v.name, type: v.type === 'integer' ? 'number' : v.type, ...(v.type === 'person' ? { options: people } : {}) });
/** Variables and constants that hold people, as choices beside the people themselves. */
export const peopleValues = (tokens: Token[], many: boolean) => tokens.filter((t) => t.company?.type === 'person' && (many || !t.company.multiple)).map((t) => ({ id: t.value, name: t.label }));

/** One setting changed. Another record type has other fields, so what was chosen from the old one goes with it. */
export function changeSetting(settings: Record<string, any>, def: Def | undefined, key: string, value: unknown): Record<string, any> {
  const next = { ...settings, [key]: value };
  // Another variable holds another kind of value.
  if (def?.settings.find((s) => s.key === key)?.type === 'variable') for (const s of def.settings) if (s.type === 'variable_value') next[s.key] = null;
  if (def?.settings.find((s) => s.key === key)?.type === 'record_type') {
    for (const s of def.settings) {
      if (s.type === 'fields') next[s.key] = Object.fromEntries(Object.entries((settings[s.key] ?? {}) as object).filter(([k]) => !k.startsWith('custom.')));
      if (s.type === 'item_field') next[s.key] = '';
    }
  }
  return next;
}

/** Gives person and stage fields their choices, so one input fits every field. */
export const withChoices = (fields: FieldDef[], people: { id: string; name: string }[], stages: StageRow[] = []): FieldDef[] =>
  fields.map((f) => (f.options ? f : f.type === 'person' ? { ...f, options: people } : f.type === 'stage' ? { ...f, options: stages.map((s) => ({ id: s.key, name: s.name })) } : f));

/** What a text or value can take from the record and the people around it. Items have no client of their own to read. */
export const recordTokens = (fields: FieldDef[], clients = true): Token[] => [
  ...fields.map((f) => ({ value: `{{record.${f.key}}}`, label: `Record: ${f.label}` })),
  { value: '{{owner.name}}', label: 'Owner: name' },
  ...(clients
    ? [
        { value: '{{contact.first_name}}', label: 'Contact: first name' },
        { value: '{{contact.phone}}', label: 'Contact: phone' },
        { value: '{{company.name}}', label: 'Company: name' },
      ]
    : []),
  { value: '{{today}}', label: 'Today' },
];

function Checks({ label, options, value, onChange, hint }: { label: string; options: { id: string; name: string }[]; value: unknown; onChange: (v: string[]) => void; hint?: string }) {
  const list: string[] = Array.isArray(value) ? value : [];
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-sm font-medium text-ink-700">{label}</legend>
      <div className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-md border border-line p-2">
        {options.map((o) => (
          <label key={o.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={list.includes(o.id)} onChange={() => onChange(list.includes(o.id) ? list.filter((x) => x !== o.id) : [...list, o.id])} /> {o.name}
          </label>
        ))}
      </div>
      {hint && <span className="text-xs text-ink-500">{hint}</span>}
    </fieldset>
  );
}

/** One setting of a rule or trigger, by its type: used by the rule boards (CRM-44) and by workflow blocks that run a rule (CRM-46). */
export function SettingInput({ s, value, onChange, cat, target, type, settings, tokens }: { s: Setting; value: any; onChange: (v: unknown) => void; cat: Catalogue; target: RuleTarget; type: string; settings: Record<string, any>; tokens: Token[] }) {
  const label = `${s.label}${s.required ? ' *' : ''}`;
  const hint = s.hint ? <span className="text-xs text-ink-500">{s.hint}</span> : null;
  const block = (body: React.ReactNode) => <Captioned label={label}>{body}{hint}</Captioned>;
  const pick = (empty: string, options: { id: string; name: string }[]) => (
    <Labeled label={label}>
      <select className={fieldClass} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{empty}</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
      {hint}
    </Labeled>
  );
  const stagesOfPipeline = cat.pipelines.find((p) => p.id === settings.pipeline_id)?.stages.filter((x) => !x.final);
  const stages = target.entity === 'deal' && settings.pipeline_id && ['change_pipeline', 'tunnel'].includes(type) ? stagesOfPipeline ?? [] : target.stages;
  const typeFields = settings.record_type ? withChoices(cat.fields[`type:${settings.record_type}`] ?? [], cat.people, cat.record_types.find((t) => t.id === settings.record_type)?.stages) : null;

  // "Find the item where … equals …" compares with a value of the chosen field.
  const match = type === 'spa_get' && s.key === 'value' ? typeFields?.find((f) => f.key === settings.field) : undefined;
  if (match) return block(<ValueInput field={match} label={s.label} value={value} tokens={tokens} onChange={onChange} />);

  // A number or an amount can come from a variable, a constant or a field of the same kind.
  const amounts = (types: string[]) => tokens.filter((t) => (t.company ? !t.company.multiple : target.fields.some((f) => types.includes(f.type) && t.value === `{{record.${f.key}}}`)));
  const variable = target.values.find((v) => v.id === settings.variable_id);

  switch (s.type) {
    case 'variable': {
      const list = target.values.filter((v) => v.kind === 'variable' && (type !== 'math' || (isNumeric(v.type) && !v.multiple)));
      const lost = value && !list.some((v) => v.id === value) ? [{ id: String(value), name: 'A deleted variable' }] : [];
      return (
        <>
          {pick(list.length ? 'Choose a variable' : type === 'math' ? 'No variable holds a number yet' : 'No variables yet', [...lost, ...list])}
          {!list.length && <p className="text-xs text-ink-500">Add one on the Variables tab of the Automation page first.</p>}
        </>
      );
    }
    case 'variable_value': {
      if (!variable) return <p className="text-xs text-ink-500">Choose a variable to set its value.</p>;
      const field = valueField(variable, cat.people);
      const from = tokens.filter((t) => !t.company || variable.multiple || !t.company.multiple);
      return block(variable.multiple ? <ManyValues field={field} label={s.label} value={value} tokens={from} onChange={onChange} /> : <ValueInput field={field} label={s.label} value={value} tokens={from} onChange={onChange} />);
    }
    case 'operand':
      return block(<ValueInput whole field={{ key: s.key, label: s.label, type: 'operand' }} label={s.label} value={value} tokens={[...amounts(['number', 'money']).filter((t) => !t.company || isNumeric(t.company.type)), ...tokens.filter((t) => t.value.startsWith('{{result.'))]} onChange={onChange} />);
    case 'text':
      return block(<TextWithTokens label={s.label} value={value} tokens={tokens} onChange={onChange} />);
    case 'textarea':
      return block(<TextWithTokens label={s.label} value={value} tokens={tokens} multiline onChange={onChange} />);
    case 'number':
      return block(<ValueInput field={{ key: s.key, label: s.label, type: 'number' }} value={value} tokens={amounts(['number'])} onChange={(v) => onChange(v === '' ? null : v)} />);
    case 'money':
      return <Captioned label={`${label} (₹)`}><ValueInput field={{ key: s.key, label: s.label, type: 'money' }} value={value} tokens={amounts(['money'])} onChange={(v) => onChange(v === '' ? null : v)} />{hint}</Captioned>;
    case 'bool':
      return <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} /> {s.label}</label>;
    case 'select':
      return <Labeled label={label}><select className={fieldClass} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>{(!s.required || !value) && <option value="">—</option>}{s.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>{hint}</Labeled>;
    case 'person':
      return pick(s.required ? 'Choose a person' : 'The record’s owner', [...cat.people, ...peopleValues(tokens, false)]);
    case 'people':
      return <Checks label={label} value={value} onChange={onChange} options={[{ id: 'owner', name: 'The record’s owner' }, ...peopleValues(tokens, true), ...cat.people]} />;
    case 'pipeline':
      return pick(s.required ? 'Choose a pipeline' : 'The same pipeline', cat.pipelines);
    case 'record_type':
      return pick(cat.record_types.length ? 'Choose a record type' : 'Create a record type in Settings first', cat.record_types);
    case 'stage':
      return pick(s.required ? 'Choose a stage' : 'The first stage', stages.map((x) => ({ id: x.key, name: x.name })));
    case 'stages':
      return <Checks label={label} value={value} onChange={onChange} hint={s.hint} options={target.stages.map((x) => ({ id: x.key, name: x.name }))} />;
    case 'seller':
      return <SellerSetting label={label} hint={s.hint} value={value ?? null} onChange={onChange} />;
    case 'product':
      return pick(s.required ? 'Choose a product' : 'Any product', cat.products);
    case 'template':
      return pick(s.required ? 'Choose a template' : 'Any template', cat.templates.filter((t) => t.record_type === target.entity).map((t) => ({ id: t.key, name: t.name })));
    case 'form':
      return pick('Any CRM form', cat.forms);
    case 'field':
      return <Checks label={label} value={value} onChange={onChange} hint={s.hint} options={target.fields.map((f) => ({ id: f.key, name: f.label }))} />;
    case 'item_field':
      return pick(typeFields ? 'Choose a field' : 'Choose a record type first', (typeFields ?? []).filter((f) => !['stage', 'datetime', 'list'].includes(f.type)).map((f) => ({ id: f.key, name: f.label })));
    case 'date_offset': {
      const v = (value ?? { amount: 1, unit: 'days' }) as { amount: number; unit: string; from?: string; at?: string };
      const dates = target.fields.filter((f) => f.type === 'date' || f.type === 'datetime');
      const { from: _from, ...sinceNow } = v;
      const { at: _at, ...anyTime } = v;
      return block(
        <div className="flex flex-wrap items-center gap-2">
          <input type="number" min={0} aria-label={`${s.label}: how long`} className={cn(fieldBase, 'w-24')} value={v.amount} onChange={(e) => onChange({ ...v, amount: Number(e.target.value) })} />
          <select aria-label={`${s.label}: unit`} className={cn(fieldBase, 'w-32')} value={v.unit} onChange={(e) => onChange({ ...v, unit: e.target.value })}>
            <option value="minutes">minutes</option><option value="hours">hours</option><option value="days">days</option>
          </select>
          <select aria-label={`${s.label}: counted from`} className={cn(fieldBase, 'min-w-0 flex-1')} value={v.from ?? ''} onChange={(e) => onChange(e.target.value ? { ...v, from: e.target.value } : sinceNow)}>
            <option value="">after the rule runs</option>
            {v.from && !dates.some((f) => f.key === v.from) && <option value={v.from}>after a removed or private date</option>}
            {dates.map((f) => <option key={f.key} value={f.key}>after: {f.label}</option>)}
          </select>
          <label className="flex items-center gap-1 text-sm">at <input type="time" aria-label={`${s.label}: at (IST)`} className={cn(fieldBase, 'w-28')} value={v.at ?? ''} onChange={(e) => onChange(e.target.value ? { ...v, at: e.target.value } : anyTime)} /> IST</label>
        </div>
      );
    }
    case 'fields': {
      const group = { modify_contact: 'contact', modify_company: 'company', modify_details: 'details' }[type];
      const spa = type === 'spa_create' || type === 'spa_edit';
      if (spa && !typeFields && !Object.keys(value ?? {}).length && type === 'spa_create') return <p className="text-xs text-ink-500">Choose a record type to set its fields.</p>;
      const from = spa ? typeFields ?? withChoices(cat.fields.item ?? [], cat.people) : group ? withChoices(cat.fields[group] ?? [], cat.people) : target.fields;
      // A new item's title has its own setting above.
      return <FieldValues label={label} fields={from.filter((f) => f.editable && !(type === 'spa_create' && f.key === 'title'))} value={value} tokens={tokens} onChange={onChange} />;
    }
  }
}

/** Fields to change and what to: each chosen from the list, with the input that fits it. */
export function FieldValues({ label, fields, value, tokens, onChange }: { label: string; fields: FieldDef[]; value: unknown; tokens: Token[]; onChange: (v: Record<string, unknown>) => void }) {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const left = fields.filter((f) => !(f.key in v));
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium text-ink-700">{label}</legend>
      {Object.entries(v).map(([k, x]) => {
        const f = fields.find((o) => o.key === k) ?? { key: k, label: 'A removed or private field', type: 'text' };
        return (
          <div key={k} className="flex flex-col gap-1 rounded-md bg-surface-subtle p-2">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-sm">{f.label}{f.type === 'money' ? ' (₹)' : ''}</span>
              <button type="button" className="shrink-0 text-xs text-ink-600 hover:underline" aria-label={`Remove ${f.label}`} onClick={() => onChange(Object.fromEntries(Object.entries(v).filter(([o]) => o !== k)))}>Remove</button>
            </div>
            <ValueInput field={f} value={x} many={f.type === 'list'} tokens={tokens} onChange={(n) => onChange({ ...v, [k]: n })} />
          </div>
        );
      })}
      <select className={fieldClass} aria-label="Add a field" value="" disabled={!left.length} onChange={(e) => e.target.value && onChange({ ...v, [e.target.value]: '' })}>
        <option value="">{left.length ? 'Add a field…' : 'Every field is listed'}</option>
        {left.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
      </select>
      {Object.keys(v).length > 0 && <p className="text-xs text-ink-500">A field left empty here is cleared on the record.</p>}
    </fieldset>
  );
}
