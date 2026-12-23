'use client';

import { Button, fieldBase, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { STEP_HINTS, STEP_LABELS, emptyStep, type Catalogue, type Step } from '@/lib/workflows';
import { StepEditor, type StepContext } from './step-editor';

export function move<T>(arr: T[], from: number, to: number): T[] {
  const copy = [...arr];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item);
  return copy;
}

/**
 * An ordered list of blocks: a whole step-by-step workflow, or what one state does when the record enters it.
 * `context.states` is set only inside a state that can be left; "Go to a state" is offered only there.
 */
export function BlockList({ title, empty, types, steps, onChange, context }: { title: string; empty: string; types: Catalogue['step_types']; steps: Step[]; onChange: (steps: Step[]) => void; context: StepContext }) {
  const patch = (id: string, change: Partial<Step>) => onChange(steps.map((x) => (x.id === id ? { ...x, ...change } : x)));
  const hint = (s: Step) => (s.type === 'condition' && context.inState ? 'Goes on only if the record meets this. Otherwise the rest of this state’s blocks are skipped.' : STEP_HINTS[s.type]);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-base font-semibold text-ink">{title}</h4>
        <select
          aria-label={`Add a block to ${title}`}
          className={fieldClass}
          style={{ width: 'auto' }}
          value=""
          onChange={(e) => {
            if (e.target.value) onChange([...steps, emptyStep(e.target.value as Step['type'])]);
          }}
        >
          <option value="">Add a block…</option>
          {types.filter((t) => t.type !== 'goto' || context.states).map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
        </select>
      </div>
      {steps.length === 0 ? (
        <p className="rounded-md border border-dashed border-line px-3 py-4 text-center text-sm text-ink-500">{empty}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {steps.map((s, i) => (
            <li key={s.id} className="rounded-lg border border-line bg-surface-subtle p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-ink text-sm text-white">{i + 1}</span>
                  <input aria-label={`Name of block ${i + 1}`} className={cn(fieldBase, 'min-w-0 flex-1 font-medium')} value={s.name} onChange={(e) => patch(s.id, { name: e.target.value })} />
                  {s.name !== STEP_LABELS[s.type] && <span className="hidden whitespace-nowrap text-sm text-ink-500 md:inline">{STEP_LABELS[s.type]}</span>}
                </div>
                <div className="flex items-center gap-1">
                  <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => onChange(move(steps, i, i - 1))} aria-label={`Move ${s.name} up`}>↑</Button>
                  <Button size="sm" variant="ghost" disabled={i === steps.length - 1} onClick={() => onChange(move(steps, i, i + 1))} aria-label={`Move ${s.name} down`}>↓</Button>
                  <Button size="sm" variant="ghost" onClick={() => onChange(steps.filter((x) => x.id !== s.id))} aria-label={`Remove ${s.name}`}>Remove</Button>
                </div>
              </div>
              <p className="mb-2 text-sm text-ink-500">{hint(s)}</p>
              <StepEditor step={s} {...context} onChange={(settings) => patch(s.id, { settings })} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
