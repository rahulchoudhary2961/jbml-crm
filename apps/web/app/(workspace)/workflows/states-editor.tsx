'use client';

import { useState } from 'react';
import { Button, Labeled, StatusChip, confirmAction, fieldBase, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { plural } from '@/lib/format';
import { newKey, type Catalogue, type StateButton, type Step, type WorkflowState } from '@/lib/workflows';
import { BlockList, move } from './block-list';
import { peopleValues } from '@/components/crm/RuleSettings';
import { PeoplePicker, type StepContext } from './step-editor';

export const MAX_STATES = 30;
const MAX_BUTTONS = 10;
const WHO = [
  { id: 'owner', name: "The record's owner" },
  { id: 'actor', name: 'Who started the workflow' },
];

const emptyState = (name: string, final = false): WorkflowState => ({ id: newKey(), name, final, steps: [], buttons: [], timeout: null });

/** A new workflow starts from a small working example: easier to change than an empty page. */
export function exampleStates(): WorkflowState[] {
  const yes = emptyState('Approved', true);
  const no = emptyState('Rejected', true);
  const start = emptyState('Waiting for review');
  start.buttons = [{ id: newKey(), label: 'Approve', to: yes.id, who: [] }, { id: newKey(), label: 'Reject', to: no.id, who: [] }];
  return [start, yes, no];
}

/** The states as they are saved: a final state has nothing that leaves it, whatever was filled in before it was made final. */
export const statesToSave = (states: WorkflowState[]): WorkflowState[] =>
  states.map((s) => (s.final ? { ...s, buttons: [], timeout: null, steps: s.steps.map((x) => ({ ...x, settings: without(x.settings, ['else_to', 'reject_to']) })) } : s));

const without = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const leadsTo = (s: WorkflowState, id: string) =>
  s.buttons.some((b) => b.to === id) || s.timeout?.to === id || s.steps.some((x) => [x.settings.state, x.settings.else_to, x.settings.reject_to].includes(id));
const unlink = (x: Step, id: string): Step => {
  const gone = ['state', 'else_to', 'reject_to'].filter((k) => x.settings[k] === id);
  return gone.length ? { ...x, settings: without(x.settings, gone) } : x;
};

/** The states of a workflow (CRM-46). Closed cards read as a map of the process; an open one shows its blocks, buttons and time limit. */
export function StatesEditor({ states, types, context, onChange }: { states: WorkflowState[]; types: Catalogue['step_types']; context: Omit<StepContext, 'states' | 'inState'>; onChange: (states: WorkflowState[]) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const nameOf = (id: string) => (id ? states.find((s) => s.id === id)?.name.trim() || 'a state with no name' : 'choose a state');
  const patch = (id: string, change: Partial<WorkflowState>) => onChange(states.map((s) => (s.id === id ? { ...s, ...change } : s)));

  const add = () => {
    const s = emptyState('');
    onChange([...states, s]);
    setOpen(s.id);
  };
  const remove = async (s: WorkflowState) => {
    const from = states.filter((x) => x.id !== s.id && leadsTo(x, s.id)).map((x) => `“${x.name}”`);
    if ((from.length || s.steps.length) && !(await confirmAction(`Remove the state “${s.name}”${s.steps.length ? ' and its blocks' : ''}?${from.length ? ` ${from.join(', ')} ${from.length > 1 ? 'lead' : 'leads'} to it: choose another state there afterwards.` : ''}`, { confirmLabel: 'Remove state' }))) return;
    onChange(
      states.filter((x) => x.id !== s.id).map((x) => ({
        ...x,
        steps: x.steps.map((b) => unlink(b, s.id)),
        buttons: x.buttons.map((b) => (b.to === s.id ? { ...b, to: '' } : b)),
        timeout: x.timeout?.to === s.id ? { ...x.timeout, to: '' } : x.timeout,
      }))
    );
  };

  return (
    <section aria-label="States" className="flex flex-col gap-2 border-t border-line pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-ink">States</h3>
          <p className="text-sm text-ink-500">A record starts in the first state and moves on until it reaches a final one.</p>
        </div>
        <Button size="sm" variant="secondary" onClick={add} disabled={states.length >= MAX_STATES} title={states.length >= MAX_STATES ? `Up to ${MAX_STATES} states` : undefined}>Add a state</Button>
      </div>
      {!states.length && <p className="rounded-md border border-dashed border-line px-3 py-4 text-center text-sm text-ink-500">No states yet. Add the one a record starts in.</p>}
      <ul className="flex flex-col gap-2">
        {states.map((s, i) => {
          const shown = open === s.id;
          const label = s.name.trim() || `State ${i + 1}`;
          const others = states.filter((x) => x.id !== s.id).map((x) => ({ id: x.id, name: x.name.trim() || 'A state with no name' }));
          return (
            <li key={s.id} className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-3">
              <div className="flex flex-wrap items-center gap-2">
                {shown ? (
                  <input aria-label={`Name of state ${i + 1}`} placeholder="e.g. Waiting for review" maxLength={100} className={cn(fieldBase, 'min-w-0 flex-1 basis-48 font-medium')} value={s.name} onChange={(e) => patch(s.id, { name: e.target.value })} />
                ) : (
                  <span className="min-w-0 flex-1 truncate text-base font-medium text-ink">{label}</span>
                )}
                {i === 0 && <StatusChip tone="info">Start</StatusChip>}
                {s.final && <StatusChip tone="success">Final</StatusChip>}
                <div className="flex items-center gap-1">
                  <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => onChange(move(states, i, i - 1))} aria-label={`Move state ${label} up`}>↑</Button>
                  <Button size="sm" variant="ghost" disabled={i === states.length - 1} onClick={() => onChange(move(states, i, i + 1))} aria-label={`Move state ${label} down`}>↓</Button>
                  <Button size="sm" variant="ghost" onClick={() => void remove(s)} aria-label={`Remove state ${label}`}>Remove</Button>
                  <Button size="sm" variant="secondary" aria-expanded={shown} aria-label={`${shown ? 'Close' : 'Edit'} state ${label}`} onClick={() => setOpen(shown ? null : s.id)}>{shown ? 'Close' : 'Edit'}</Button>
                </div>
              </div>

              {!shown && (
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-500">
                  {s.steps.length > 0 && <li>{plural(s.steps.length, 'block')}</li>}
                  {!s.final && s.buttons.map((b) => <li key={b.id}><span className="text-ink-700">{b.label || 'Button'}</span> → {nameOf(b.to)}</li>)}
                  {!s.final && s.timeout && <li>After {plural(s.timeout.amount, s.timeout.unit.slice(0, -1))} → {nameOf(s.timeout.to)}</li>}
                  {!s.final && !s.buttons.length && !s.timeout && !s.steps.some((x) => x.type === 'goto') && <li className="text-warning-strong">No way out yet</li>}
                  {s.final && !s.steps.length && <li>The workflow ends here.</li>}
                </ul>
              )}

              {shown && (
                <>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={s.final} onChange={(e) => patch(s.id, { final: e.target.checked })} />
                    Final state: the workflow ends here
                  </label>
                  <BlockList title="When a record enters this state" empty="Nothing happens on entering. Add a block to tell someone, ask for approval, and more." types={types} steps={s.steps} onChange={(steps) => patch(s.id, { steps })} context={{ ...context, inState: true, states: s.final ? undefined : others }} />
                  {!s.final && (
                    <>
                      <Buttons buttons={s.buttons} others={others} people={context.people} values={peopleValues(context.tokens, true)} onChange={(buttons) => patch(s.id, { buttons })} />
                      <TimeLimit value={s.timeout} others={others} onChange={(timeout) => patch(s.id, { timeout })} />
                    </>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

type Target = { id: string; name: string };

export function StatePicker({ label, value, states, none, onChange }: { label: string; value: string; states: Target[]; none: string; onChange: (id: string) => void }) {
  return (
    <select aria-label={label} className={fieldClass} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{none}</option>
      {states.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select>
  );
}

function Buttons({ buttons, others, people, values, onChange }: { buttons: StateButton[]; others: Target[]; people: Target[]; values: Target[]; onChange: (b: StateButton[]) => void }) {
  const patch = (id: string, change: Partial<StateButton>) => onChange(buttons.map((b) => (b.id === id ? { ...b, ...change } : b)));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-base font-semibold text-ink">Buttons</h4>
        <Button size="sm" variant="secondary" disabled={buttons.length >= MAX_BUTTONS} title={buttons.length >= MAX_BUTTONS ? `Up to ${MAX_BUTTONS} buttons` : undefined} onClick={() => onChange([...buttons, { id: newKey(), label: '', to: '', who: [] }])}>Add a button</Button>
      </div>
      {!buttons.length && <p className="text-sm text-ink-500">Buttons appear on the record while it is in this state, and move it to another one.</p>}
      {buttons.map((b, i) => {
        const some = b.who.length > 0;
        return (
          <div key={b.id} className="flex flex-col gap-2 rounded-md border border-line p-3">
            <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
              <Labeled label="Button">
                <input aria-label={`Name of button ${i + 1}`} className={fieldClass} maxLength={60} placeholder="e.g. Approve" value={b.label} onChange={(e) => patch(b.id, { label: e.target.value })} />
              </Labeled>
              <Labeled label="Moves it to">
                <StatePicker label={`Where button ${i + 1} goes`} value={b.to} states={others} none="Choose a state" onChange={(to) => patch(b.id, { to })} />
              </Labeled>
              <Labeled label="Who can press it">
                <select aria-label={`Who can press button ${i + 1}`} className={fieldClass} value={some ? 'some' : 'any'} onChange={(e) => patch(b.id, { who: e.target.value === 'some' ? ['owner'] : [] })}>
                  <option value="any">Anyone who can edit</option>
                  <option value="some">Only these people</option>
                </select>
              </Labeled>
            </div>
            {/* Nobody ticked would mean everybody, so the last one stays ticked. */}
            {some && <PeoplePicker tokens={[...WHO, ...values]} value={b.who} people={people} onChange={(who) => who.length && patch(b.id, { who })} />}
            {some && <p className="text-sm text-ink-500">They must also be able to see the record.{b.who.length === 1 && ' At least one stays ticked: choose “Anyone who can edit” to open it to everyone.'}</p>}
            <Button size="sm" variant="ghost" className="self-end" aria-label={`Remove button ${b.label || i + 1}`} onClick={() => onChange(buttons.filter((x) => x.id !== b.id))}>Remove button</Button>
          </div>
        );
      })}
    </div>
  );
}

function TimeLimit({ value, others, onChange }: { value: WorkflowState['timeout']; others: Target[]; onChange: (v: WorkflowState['timeout']) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked ? { amount: 2, unit: 'days', to: '' } : null)} />
        Time limit: move on by itself if nobody acts
      </label>
      {value && (
        <div className="grid grid-cols-1 items-end gap-2 md:grid-cols-3">
          <Labeled label="After">
            <input aria-label="Time limit, how many" type="number" min={1} className={fieldClass} value={value.amount || ''} onChange={(e) => onChange({ ...value, amount: Number(e.target.value) })} />
          </Labeled>
          <Labeled label="Unit">
            <select aria-label="Time limit, unit" className={fieldClass} value={value.unit} onChange={(e) => onChange({ ...value, unit: e.target.value as NonNullable<WorkflowState['timeout']>['unit'] })}>
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
            </select>
          </Labeled>
          <Labeled label="Moves it to">
            <StatePicker label="Where the time limit goes" value={value.to} states={others} none="Choose a state" onChange={(to) => onChange({ ...value, to })} />
          </Labeled>
        </div>
      )}
    </div>
  );
}
