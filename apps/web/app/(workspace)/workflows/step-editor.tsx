'use client';

import { Labeled, fieldClass } from '@/components/ui';
import type { FieldDef, RuleDef, Step } from '@/lib/workflows';

type Person = { id: string; name: string };
const TOKENS = [
  { id: 'owner', name: "The record's owner" },
  { id: 'actor', name: 'Who started the run (e.g. the closer)' },
  { id: 'me', name: 'Whoever the block acts as' },
];

/** A small, fixed picker: people plus the special tokens every value in this engine understands. */
function PeoplePicker({ value, people, onChange }: { value: string[]; people: Person[]; onChange: (v: string[]) => void }) {
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  return (
    <div className="flex max-h-32 flex-col gap-1 overflow-y-auto rounded-md border border-line p-2">
      {[...TOKENS, ...people].map((p) => (
        <label key={p.id} className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={value.includes(p.id)} onChange={() => toggle(p.id)} />
          {p.name}
        </label>
      ))}
    </div>
  );
}

const num = (v: unknown, fallback = 1) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

/** The settings form for one block, by its type. Every value may hold a {{record.field}}, {{var.key}} or plain text. */
export function StepEditor({
  step,
  fields,
  people,
  rules,
  onChange,
}: {
  step: Step;
  fields: FieldDef[];
  people: Person[];
  rules: RuleDef[];
  onChange: (settings: Record<string, unknown>) => void;
}) {
  const s = step.settings;
  const set = (patch: Record<string, unknown>) => onChange({ ...s, ...patch });
  const editable = fields.filter((f) => f.editable);

  if (step.type === 'condition') {
    const conds = (s.conditions as any[][])?.[0] ?? [];
    return (
      <Labeled label="Stops here unless">
        <div className="flex flex-col gap-1">
          {conds.map((c, i) => (
            <div key={i} className="flex items-center gap-2 text-sm">
              <select className={fieldClass} value={c.field ?? ''} onChange={(e) => set({ conditions: [replaceAt(conds, i, { ...c, field: e.target.value })] })}>
                <option value="">Field…</option>
                {fields.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
              </select>
              <select className={fieldClass} value={c.op ?? 'eq'} onChange={(e) => set({ conditions: [replaceAt(conds, i, { ...c, op: e.target.value })] })}>
                {['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'contains', 'empty', 'not_empty'].map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
              <input className={fieldClass} value={String(c.value ?? '')} onChange={(e) => set({ conditions: [replaceAt(conds, i, { ...c, value: e.target.value })] })} />
              <button type="button" className="text-sm text-danger-text" onClick={() => set({ conditions: [conds.filter((_, j) => j !== i)] })}>
                Remove
              </button>
            </div>
          ))}
          <button type="button" className="self-start text-sm text-primary" onClick={() => set({ conditions: [[...conds, { field: fields[0]?.key ?? '', op: 'eq', value: '' }]] })}>
            + Add condition
          </button>
        </div>
      </Labeled>
    );
  }

  if (step.type === 'set_variable') {
    return (
      <div className="grid grid-cols-2 gap-2">
        <Labeled label="Variable name">
          <input className={fieldClass} value={String(s.key ?? '')} onChange={(e) => set({ key: e.target.value })} placeholder="who" />
        </Labeled>
        <Labeled label="Value">
          <input className={fieldClass} value={String(s.value ?? '')} onChange={(e) => set({ value: e.target.value })} placeholder="{{record.name}}" />
        </Labeled>
      </div>
    );
  }

  if (step.type === 'set_field') {
    const map = (s.fields as Record<string, unknown>) ?? {};
    return (
      <div className="flex flex-col gap-2">
        {editable.map((f) => (
          <Labeled key={f.key} label={f.label} className="flex-row items-center gap-2">
            <input
              className={fieldClass}
              value={String(map[f.key] ?? '')}
              placeholder="Leave empty to not change it"
              onChange={(e) => set({ fields: { ...map, [f.key]: e.target.value || undefined } })}
            />
          </Labeled>
        ))}
      </div>
    );
  }

  if (step.type === 'notification') {
    return (
      <div className="flex flex-col gap-2">
        <Labeled label="To">
          <PeoplePicker value={(s.to as string[]) ?? []} people={people} onChange={(v) => set({ to: v })} />
        </Labeled>
        <Labeled label="Message">
          <textarea className={fieldClass} rows={2} value={String(s.text ?? '')} onChange={(e) => set({ text: e.target.value })} placeholder="{{record.name}} needs attention" />
        </Labeled>
      </div>
    );
  }

  if (step.type === 'task') {
    const due = (s.due_in as { amount?: number; unit?: string }) ?? { amount: 1, unit: 'days' };
    return (
      <div className="flex flex-col gap-2">
        <Labeled label="Title">
          <input className={fieldClass} value={String(s.title ?? '')} onChange={(e) => set({ title: e.target.value })} placeholder="Prepare documents" />
        </Labeled>
        <Labeled label="Description (optional)">
          <textarea className={fieldClass} rows={2} value={String(s.description ?? '')} onChange={(e) => set({ description: e.target.value })} />
        </Labeled>
        <div className="grid grid-cols-2 gap-2">
          <Labeled label="Responsible">
            <PeoplePicker value={(s.responsible as string[]) ?? []} people={people} onChange={(v) => set({ responsible: v.slice(-1) })} />
          </Labeled>
          <Labeled label="Observers">
            <PeoplePicker value={(s.observers as string[]) ?? []} people={people} onChange={(v) => set({ observers: v })} />
          </Labeled>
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
        <Labeled label="Approvers">
          <PeoplePicker value={(s.approvers as string[]) ?? []} people={people} onChange={(v) => set({ approvers: v })} />
        </Labeled>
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
    const chosen = rules.find((r) => r.type === s.rule_type);
    return (
      <div className="flex flex-col gap-2">
        <Labeled label="Rule">
          <select className={fieldClass} value={String(s.rule_type ?? '')} onChange={(e) => set({ rule_type: e.target.value, settings: {} })}>
            <option value="">Choose a rule…</option>
            {rules.map((r) => (
              <option key={r.type} value={r.type}>
                {r.group} — {r.label}
              </option>
            ))}
          </select>
        </Labeled>
        {chosen && chosen.settings.length > 0 && (
          <div className="flex flex-col gap-2 rounded-md border border-line p-2">
            {chosen.settings.map((st) => (
              <Labeled key={st.key} label={st.label} className="flex-row items-center gap-2">
                <input
                  className={fieldClass}
                  value={String(((s.settings as Record<string, unknown>) ?? {})[st.key] ?? '')}
                  onChange={(e) => set({ settings: { ...(s.settings as Record<string, unknown> | undefined), [st.key]: e.target.value } })}
                />
              </Labeled>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (step.type === 'loop') {
    const inner = (s.steps as Step[]) ?? [];
    return (
      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-3 gap-2">
          <Labeled label="Over">
            <select className={fieldClass} value={String(s.source_entity ?? 'deal')} onChange={(e) => set({ source_entity: e.target.value })}>
              {['lead', 'deal', 'contact', 'company', 'invoice'].map((e) => (
                <option key={e} value={e}>
                  {e}
                </option>
              ))}
            </select>
          </Labeled>
          <Labeled label="Where field">
            <input className={fieldClass} value={String(s.field ?? '')} onChange={(e) => set({ field: e.target.value })} placeholder="owner_id" />
          </Labeled>
          <Labeled label="Equals">
            <input className={fieldClass} value={String(s.value ?? '')} onChange={(e) => set({ value: e.target.value })} placeholder="{{record.owner_id}}" />
          </Labeled>
        </div>
        <Labeled label="On each one, send a notification (the only nested block this screen builds; import a file for more)">
          <div className="flex flex-col gap-2 rounded-md border border-line p-2">
            <PeoplePicker value={(inner[0]?.settings.to as string[]) ?? []} people={people} onChange={(v) => set({ steps: [{ id: inner[0]?.id ?? 'inner', type: 'notification', name: 'Tell', settings: { ...inner[0]?.settings, to: v } }] })} />
            <input
              className={fieldClass}
              placeholder="Message"
              value={String(inner[0]?.settings.text ?? '')}
              onChange={(e) => set({ steps: [{ id: inner[0]?.id ?? 'inner', type: 'notification', name: 'Tell', settings: { ...inner[0]?.settings, text: e.target.value } }] })}
            />
          </div>
        </Labeled>
      </div>
    );
  }

  return null;
}

function replaceAt<T>(arr: T[], i: number, v: T): T[] {
  const copy = [...arr];
  copy[i] = v;
  return copy;
}
