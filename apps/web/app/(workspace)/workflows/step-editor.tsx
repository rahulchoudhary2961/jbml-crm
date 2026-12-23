'use client';

import { Labeled, fieldClass } from '@/components/ui';
import { ConditionsInput } from '@/components/crm/ConditionsInput';
import { FieldValues, SettingInput, changeSetting, recordTokens, withChoices } from '@/components/crm/RuleSettings';
import { Captioned, TextWithTokens, ValueInput, type Token } from '@/components/crm/ValueInput';
import type { AutoEntity, Catalogue as RuleCatalogue, Condition, FieldDef } from '@/lib/automation';
import { ENTITIES, type RuleDef, type Step, type WorkflowEntity } from '@/lib/workflows';

type Person = { id: string; name: string };
const TOKENS = [
  { id: 'owner', name: "The record's owner" },
  { id: 'actor', name: 'Who started the run (e.g. the closer)' },
  { id: 'me', name: 'Whoever the block acts as' },
];

/** A small, fixed picker: people plus the special tokens every value in this engine understands. */
export function PeoplePicker({ value, people, tokens = TOKENS, onChange }: { value: string[]; people: Person[]; tokens?: Person[]; onChange: (v: string[]) => void }) {
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  return (
    <div className="flex max-h-32 flex-col gap-1 overflow-y-auto rounded-md border border-line p-2">
      {[...tokens, ...people].map((p) => (
        <label key={p.id} className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={value.includes(p.id)} onChange={() => toggle(p.id)} />
          {p.name}
        </label>
      ))}
    </div>
  );
}

const num = (v: unknown, fallback = 1) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

/** What every block of a workflow needs to know to be filled in. */
export interface StepContext {
  entity: WorkflowEntity;
  /** Every kind of record's fields: a loop runs over another kind. */
  fieldsOf: Record<WorkflowEntity, FieldDef[]>;
  tokens: Token[];
  operators: Record<string, string>;
  people: Person[];
  rules: RuleDef[];
  ruleCatalogue: RuleCatalogue;
  /** The block belongs to a state of a state-based workflow. */
  inState?: boolean;
  /** The states it may lead to; not set in a step-by-step workflow or in a final state. */
  states?: { id: string; name: string }[];
}

/** The settings form for one block, by its type. Every value may hold a {{record.field}}, {{var.key}} or plain text. */
export function StepEditor({
  step,
  entity,
  fieldsOf,
  tokens,
  operators,
  people,
  rules,
  ruleCatalogue,
  states,
  onChange,
}: StepContext & {
  step: Step;
  onChange: (settings: Record<string, unknown>) => void;
}) {
  const s = step.settings;
  const set = (patch: Record<string, unknown>) => onChange({ ...s, ...patch });
  const fields = fieldsOf[entity];

  // A block's way to another state: "" keeps the usual behaviour.
  const goTo = (key: 'state' | 'else_to' | 'reject_to', label: string, none: string) =>
    states && (
      <Labeled label={label}>
        <select className={fieldClass} value={String(s[key] ?? '')} onChange={(e) => set({ [key]: e.target.value || undefined })}>
          <option value="">{none}</option>
          {states.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </Labeled>
    );

  if (step.type === 'goto') return goTo('state', 'State', 'Choose a state') ?? <p className="text-sm text-danger-text">A final state cannot be left. Remove this block.</p>;

  if (step.type === 'condition') {
    return (
      <div className="flex flex-col gap-2">
        <ConditionsInput legend="Goes on only if" none="Nothing to check yet: it always goes on." fields={fields} operators={operators} value={(s.conditions as Condition[][]) ?? []} onChange={(conditions) => set({ conditions })} />
        {goTo('else_to', 'If not met', 'Skip the rest of this state’s blocks')}
      </div>
    );
  }

  if (step.type === 'set_variable') {
    const name = String(s.key ?? '');
    const bad = !!name && !/^[A-Za-z0-9_-]+$/.test(name);
    return (
      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          <Labeled label="Variable name">
            {/* {{var.name}} has no spaces in it, so none are taken here. */}
            <input className={fieldClass} maxLength={40} aria-invalid={bad} value={name} onChange={(e) => set({ key: e.target.value.replace(/\s+/g, '_') })} placeholder="e.g. budget_ok" />
          </Labeled>
          <Captioned label="Value">
            <TextWithTokens label="Value" value={s.value} tokens={tokens} onChange={(value) => set({ value })} />
          </Captioned>
        </div>
        {bad ? (
          <p role="alert" className="text-sm text-danger-text">Use only English letters, numbers, - and _ in the name.</p>
        ) : (
          name && <p className="text-sm text-ink-500">Later blocks use it as <code className="text-ink-700">{`{{var.${name}}}`}</code>. It is also in their list of fields.</p>
        )}
      </div>
    );
  }

  if (step.type === 'set_field') {
    return <FieldValues label="Fields to change" fields={fields.filter((f) => f.editable)} value={s.fields} tokens={tokens} onChange={(v) => set({ fields: v })} />;
  }

  if (step.type === 'notification') {
    return (
      <div className="flex flex-col gap-2">
        <Captioned label="To">
          <PeoplePicker value={(s.to as string[]) ?? []} people={people} onChange={(v) => set({ to: v })} />
        </Captioned>
        <Captioned label="Message">
          <TextWithTokens label="Message" multiline value={s.text} tokens={tokens} placeholder="This deal needs your attention" onChange={(text) => set({ text })} />
        </Captioned>
      </div>
    );
  }

  if (step.type === 'task') {
    const due = (s.due_in as { amount?: number; unit?: string }) ?? { amount: 1, unit: 'days' };
    return (
      <div className="flex flex-col gap-2">
        <Captioned label="Title">
          <TextWithTokens label="Title" value={s.title} tokens={tokens} placeholder="Prepare documents" onChange={(title) => set({ title })} />
        </Captioned>
        <Captioned label="Description (optional)">
          <TextWithTokens label="Description" multiline value={s.description} tokens={tokens} onChange={(description) => set({ description })} />
        </Captioned>
        <div className="grid grid-cols-2 gap-2">
          <Captioned label="Responsible">
            <PeoplePicker value={(s.responsible as string[]) ?? []} people={people} onChange={(v) => set({ responsible: v.slice(-1) })} />
          </Captioned>
          <Captioned label="Observers">
            <PeoplePicker value={(s.observers as string[]) ?? []} people={people} onChange={(v) => set({ observers: v })} />
          </Captioned>
        </div>
        <Labeled label="Due in">
          <div className="flex items-center gap-2">
            <input type="number" min={0} className={fieldClass} style={{ width: 80 }} value={due.amount ?? 1} onChange={(e) => set({ due_in: { ...due, amount: num(e.target.value) } })} />
            <select className={fieldClass} value={due.unit ?? 'days'} onChange={(e) => set({ due_in: { ...due, unit: e.target.value } })}>
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
            </select>
          </div>
        </Labeled>
      </div>
    );
  }

  if (step.type === 'approval') {
    const chosen = (s.approvers as string[]) ?? [];
    const nameOf = (id: string) => [...TOKENS, ...people].find((p) => p.id === id)?.name ?? 'Someone who left';
    return (
      <div className="flex flex-col gap-2">
        <Captioned label="Approvers">
          <PeoplePicker value={(s.approvers as string[]) ?? []} people={people} onChange={(v) => set({ approvers: v })} />
        </Captioned>
        <Labeled label="Needs">
          <select className={fieldClass} value={String(s.mode ?? 'all')} onChange={(e) => set({ mode: e.target.value })}>
            <option value="all">Every approver</option>
            <option value="turn">Every approver, in turn</option>
            <option value="any">Any one approver</option>
          </select>
        </Labeled>
        {s.mode === 'turn' && chosen.length > 1 && (
          <div className="flex flex-col gap-1">
            <p className="text-sm text-ink-500">Asked in this order. Each is asked only after the one before approves.</p>
            <ol className="flex flex-col gap-1">
              {chosen.map((id, i) => (
                <li key={id} className="flex items-center gap-2 text-sm">
                  <span className="w-5 text-ink-500">{i + 1}.</span>
                  <span className="flex-1">{nameOf(id)}</span>
                  <button
                    type="button"
                    className="text-sm text-primary hover:underline disabled:text-ink-500 disabled:no-underline"
                    disabled={i === 0}
                    onClick={() => set({ approvers: chosen.map((x, j) => (j === i - 1 ? id : j === i ? chosen[i - 1] : x)) })}
                    aria-label={`Ask ${nameOf(id)} earlier`}
                  >
                    Earlier
                  </button>
                </li>
              ))}
            </ol>
          </div>
        )}
        {goTo('reject_to', 'If rejected', 'Stop the workflow')}
      </div>
    );
  }

  if (step.type === 'wait') {
    const amount = num(s.amount);
    return (
      <Labeled label="Wait for">
        <div className="flex items-center gap-2">
          <input type="number" min={0} className={fieldClass} style={{ width: 80 }} value={amount} onChange={(e) => set({ amount: num(e.target.value) })} />
          <select className={fieldClass} value={String(s.unit ?? 'days')} onChange={(e) => set({ unit: e.target.value })}>
            <option value="minutes">minutes</option>
            <option value="hours">hours</option>
            <option value="days">days</option>
          </select>
        </div>
      </Labeled>
    );
  }

  if (step.type === 'rule') {
    const chosen = ruleCatalogue.rules.find((r) => r.type === s.rule_type);
    const settings = (s.settings as Record<string, unknown> | undefined) ?? {};
    const auto = entity as AutoEntity;
    const target = { entity: auto, fields, stages: (fields.find((f) => f.type === 'stage')?.options ?? []).map((o) => ({ key: o.id, name: o.name })) };
    return (
      <div className="flex flex-col gap-2">
        <Labeled label="Rule">
          <select className={fieldClass} value={String(s.rule_type ?? '')} onChange={(e) => {
            // A new rule starts with its own usual settings, as it does on the Automation page.
            const def = ruleCatalogue.rules.find((r) => r.type === e.target.value);
            set({ rule_type: e.target.value, settings: Object.fromEntries((def?.settings ?? []).filter((x) => x.default !== undefined).map((x) => [x.key, x.default])) });
          }}>
            <option value="">Choose a rule…</option>
            {[...new Set(rules.map((r) => r.group))].map((g) => (
              <optgroup key={g} label={g}>
                {rules.filter((r) => r.group === g).map((r) => <option key={r.type} value={r.type}>{r.label}</option>)}
              </optgroup>
            ))}
          </select>
        </Labeled>
        {!rules.length && <p className="text-sm text-ink-500">Automation rules run on leads, deals, quotes and invoices.</p>}
        {chosen?.note && <p className="text-xs text-ink-500">{chosen.note}</p>}
        {chosen?.settings.map((st) => (
          <SettingInput key={st.key} s={st} value={settings[st.key]} onChange={(v) => set({ settings: changeSetting(settings, chosen, st.key, v) })} cat={ruleCatalogue} target={target} type={chosen.type} settings={settings} tokens={tokens} />
        ))}
      </div>
    );
  }

  if (step.type === 'loop') {
    const inner = (s.steps as Step[]) ?? [];
    const over = String(s.source_entity ?? 'deal') as WorkflowEntity;
    // One value per record is matched: a field with many choices, or an exact moment, cannot be.
    const matchable = withChoices(fieldsOf[over], people).filter((f) => f.type !== 'list' && f.type !== 'datetime');
    const by = matchable.find((f) => f.key === s.field);
    const tell = (patch: Record<string, unknown>) => set({ steps: [{ id: inner[0]?.id ?? 'inner', type: 'notification', name: 'Tell', settings: { ...inner[0]?.settings, ...patch } }] });
    return (
      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          <Labeled label="Over">
            <select className={fieldClass} value={over} onChange={(e) => set({ source_entity: e.target.value, field: '', value: '' })}>
              {ENTITIES.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
            </select>
          </Labeled>
          <Labeled label="Where">
            <select className={fieldClass} value={String(s.field ?? '')} onChange={(e) => set({ field: e.target.value, value: '' })}>
              <option value="">Choose a field</option>
              {!!s.field && !by && <option value={String(s.field)}>A removed or private field</option>}
              {matchable.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
            </select>
          </Labeled>
        </div>
        {by && (
          <Captioned label="Equals">
            <ValueInput field={by} label="Equals" value={s.value} tokens={tokens} onChange={(value) => set({ value })} />
          </Captioned>
        )}
        <Captioned label="For each one, tell">
          <PeoplePicker value={(inner[0]?.settings.to as string[]) ?? []} people={people} onChange={(to) => tell({ to })} />
        </Captioned>
        <Captioned label="Message">
          <TextWithTokens label="Message" multiline value={inner[0]?.settings.text} tokens={recordTokens(fieldsOf[over])} onChange={(text) => tell({ text })} />
        </Captioned>
      </div>
    );
  }

  return null;
}
