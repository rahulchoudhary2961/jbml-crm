'use client';

import { Button, Labeled, fieldBase, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { recordTokens } from '@/components/crm/RuleSettings';
import { Captioned, ValueInput, valueTokens, type Token } from '@/components/crm/ValueInput';
import { usableValues, type CompanyValue, type FieldDef } from '@/lib/automation';
import { ENTITIES, STEP_HINTS, STEP_LABELS, emptyStep, lostValues, type Catalogue, type Step, type WorkflowEntity } from '@/lib/workflows';
import { StepEditor, type StepContext } from './step-editor';

export function move<T>(arr: T[], from: number, to: number): T[] {
  const copy = [...arr];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item);
  return copy;
}

/**
 * An ordered list of blocks: a whole step-by-step workflow, what one state does when the record enters it, or what a loop does with each
 * of its records (`within` is then the loop's name, so that every control in it has a name of its own).
 * `context.states` is set only inside a state that can be left; "Go to a state" is offered only there.
 */
export function BlockList({ title, empty, types, steps, onChange, context, within }: { title: string; empty: string; types: Catalogue['step_types']; steps: Step[]; onChange: (steps: Step[]) => void; context: StepContext; within?: string }) {
  const patch = (id: string, change: Partial<Step>) => onChange(steps.map((x) => (x.id === id ? { ...x, ...change } : x)));
  const hint = (s: Step) => (s.type === 'condition' && context.inState ? 'Goes on only if the record meets this. Otherwise the rest of this state’s blocks are skipped.' : STEP_HINTS[s.type]);
  const offered = types.filter((t) => (within === undefined ? t.type !== 'goto' || context.states : t.in_loop));
  const full = within !== undefined && steps.length >= context.loopMax;
  const at = within === undefined ? '' : ` in ${within}`;
  const Title = within === undefined ? 'h4' : 'h5';
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Title className="text-base font-semibold text-ink">{title}</Title>
        <select
          aria-label={`Add a block to ${title}${at}`}
          className={fieldClass}
          style={{ width: 'auto' }}
          value=""
          disabled={full}
          onChange={(e) => {
            if (e.target.value) onChange([...steps, emptyStep(e.target.value as Step['type'])]);
          }}
        >
          <option value="">{full ? `Up to ${context.loopMax} blocks` : 'Add a block…'}</option>
          {offered.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
        </select>
      </div>
      {steps.length === 0 ? (
        <p className="rounded-md border border-dashed border-line px-3 py-4 text-center text-sm text-ink-500">{empty}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {steps.map((s, i) => {
            const label = STEP_LABELS[s.type] ?? s.type;
            const called = `${s.name.trim() || label}${at}`;
            const lost = lostValues(s, context.fieldsOf[context.entity] ?? []);
            return (
              <li key={s.id} className={cn('rounded-lg border border-line bg-surface-subtle', within === undefined ? 'p-3' : 'p-2 md:p-3')}>
                <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
                  <div className="flex min-w-0 flex-1 basis-48 items-center gap-2">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-ink text-sm text-white">{i + 1}</span>
                    <input aria-label={`Name of block ${i + 1}${at}`} className={cn(fieldBase, 'min-w-0 flex-1 font-medium')} value={s.name} placeholder={label} onChange={(e) => patch(s.id, { name: e.target.value })} />
                    {s.name !== label && <span className="hidden whitespace-nowrap text-sm text-ink-500 md:inline">{label}</span>}
                  </div>
                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => onChange(move(steps, i, i - 1))} aria-label={`Move ${called} up`}>↑</Button>
                    <Button size="sm" variant="ghost" disabled={i === steps.length - 1} onClick={() => onChange(move(steps, i, i + 1))} aria-label={`Move ${called} down`}>↓</Button>
                    <Button size="sm" variant="ghost" onClick={() => onChange(steps.filter((x) => x.id !== s.id))} aria-label={`Remove ${called}`}>Remove</Button>
                  </div>
                </div>
                {within !== undefined && !types.some((t) => t.type === s.type && t.in_loop) ? (
                  // From an imported file: kept as it came, but the workflow cannot be turned on with it.
                  <p className="text-sm text-warning-strong">This kind of block cannot run inside a loop. Remove it to turn the workflow on.</p>
                ) : (
                  <>
                    <p className="mb-2 text-sm text-ink-500">{hint(s)}</p>
                    {s.type === 'loop' ? (
                      <LoopEditor step={s} types={types} context={context} onChange={(settings) => patch(s.id, { settings })} />
                    ) : (
                      <StepEditor step={s} {...context} onChange={(settings) => patch(s.id, { settings })} />
                    )}
                    {lost.length > 0 && <p className="mt-2 text-sm text-warning-strong">It uses {lost.join(', ')}, which {MANY[context.entity]} do not have. That would be left empty.</p>}
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

const MANY = Object.fromEntries(ENTITIES.map((e) => [e.id, e.label.toLowerCase()])) as Record<WorkflowEntity, string>;

/** What a loop's own blocks can put into a text: the looped record and who is around it, then what is the same for all of them. */
const eachTokens = (over: WorkflowEntity, fields: FieldDef[], outer: Token[], values: CompanyValue[]): Token[] => [
  ...valueTokens(usableValues(values, over)),
  ...recordTokens(fields).map((t) => ({ ...t, label: t.label.replace(/^Record: /, `Each ${over}: `).replace(/^Owner: /, `Each ${over}’s owner: `) })),
  ...outer.filter((t) => /^\{\{(actor|var)\./.test(t.value)),
];

/** A loop: which records it goes through, and the blocks it runs on each. Those read the looped record, not the one the workflow runs on. */
function LoopEditor({ step, types, context, onChange }: { step: Step; types: Catalogue['step_types']; context: StepContext; onChange: (settings: Record<string, unknown>) => void }) {
  const s = step.settings;
  const set = (patch: Record<string, unknown>) => onChange({ ...s, ...patch });
  const inner = (s.steps as Step[] | undefined) ?? [];
  const over = (s.source_entity as WorkflowEntity | undefined) || context.entity;
  const fields = context.fieldsOf[over] ?? [];
  // One value per record is matched: a field with many choices, or an exact moment, cannot be.
  const matchable = fields.filter((f) => f.type !== 'list' && f.type !== 'datetime');
  const by = matchable.find((f) => f.key === s.field);
  // Another kind of record has other fields, so what was to be written into the old one's goes.
  const choose = (next: WorkflowEntity) => {
    const has = (key: string) => context.fieldsOf[next].some((f) => f.key === key && f.editable);
    const kept = (x: Step): Step =>
      x.type === 'set_field' ? { ...x, settings: { ...x.settings, fields: Object.fromEntries(Object.entries((x.settings.fields ?? {}) as object).filter(([k]) => has(k))) } } : x;
    set({ source_entity: next, field: '', value: '', steps: inner.map(kept) });
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
        <Labeled label="Over">
          <select className={fieldClass} value={over} onChange={(e) => choose(e.target.value as WorkflowEntity)}>
            {ENTITIES.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
          </select>
        </Labeled>
        <Labeled label="Where">
          <select className={fieldClass} value={String(s.field ?? '')} onChange={(e) => set({ source_entity: over, field: e.target.value, value: '' })}>
            <option value="">Choose a field</option>
            {!!s.field && !by && <option value={String(s.field)}>A removed or private field</option>}
            {matchable.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
          </select>
        </Labeled>
      </div>
      {by && (
        <Captioned label="Equals">
          <ValueInput field={by} label="Equals" value={s.value} tokens={context.tokens} onChange={(value) => set({ value })} />
        </Captioned>
      )}
      <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-2 md:p-3">
        <BlockList
          title={`For each ${over}`}
          within={step.name.trim() || 'the loop'}
          empty={`Nothing happens yet. Add a task, a notification or a field to set, for each ${over}.`}
          types={types}
          steps={inner}
          onChange={(steps) => set({ steps })}
          context={{ ...context, entity: over, tokens: eachTokens(over, fields, context.tokens, context.ruleCatalogue.values), inLoop: true, inState: false, states: undefined }}
        />
        <p className="text-sm text-ink-500">
          They run in this order and read each {over}, not the {context.entity} the workflow runs on. To use a value of that one here, save it first with a “Set variable” block.
        </p>
      </div>
    </div>
  );
}
