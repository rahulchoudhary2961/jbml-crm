import type { WorkflowEntity } from './records.js';

/** The blocks a workflow (CRM-46) can hold. 'rule' runs any "ready" phase 7 automation rule by type, so sending email, changing
 * the responsible person, creating CRM items and the rest of the catalogue in automation/catalogue.ts never need reimplementing
 * here. pause and the two "wait for stage" rules are excluded: this module's own 'wait' block (and its sequential, not staged,
 * flow) replaces them. */
export const STEP_TYPES = ['condition', 'set_variable', 'set_field', 'notification', 'task', 'approval', 'wait', 'loop', 'rule', 'goto'] as const;
export type StepType = (typeof STEP_TYPES)[number];

export const EXCLUDED_RULE_TYPES = new Set(['pause', 'wait_lead_stage', 'wait_deal_stage']);

export type Step = { id: string; type: StepType; name: string; settings: Record<string, unknown> };

export const STEP_LABELS: Record<StepType, string> = {
  condition: 'Condition',
  set_variable: 'Set variable',
  set_field: 'Set field',
  notification: 'Notification',
  task: 'Task',
  approval: 'Approval',
  wait: 'Wait',
  loop: 'Loop over records',
  rule: 'Run an automation rule',
  goto: 'Go to a state',
};

/** A way out of a state that people take by hand. `who` may press it: ids, "owner" or "actor"; empty means anyone who can change the record. */
export type StateButton = { id: string; label: string; to: string; who: string[] };
/**
 * A state of a state-based workflow. Its blocks run when the record enters it; a final state ends the run once they are done, any other
 * waits there until a button, a "Go to a state" block, an approval's or condition's answer, or its time limit moves it on.
 */
export type State = { id: string; name: string; final: boolean; steps: Step[]; buttons: StateButton[]; timeout: { amount: number; unit: 'minutes' | 'hours' | 'days'; to: string } | null };
/** How often one run may change state: past it the workflow is going round in circles, and is stopped with that reason. */
export const MAX_MOVES = 100;

export const START_MODES = ['create', 'change', 'manual'] as const;
export type StartMode = (typeof START_MODES)[number];

/** A short, human value: a constant, {{record.field}} / {{var.key}} / {{owner.name}}, or "now + 2 days" for a date. */
export type Value = string | number | boolean | null | { amount: number; unit: 'minutes' | 'hours' | 'days' } | undefined;

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const filled = (v: unknown) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length) && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);

/** What a block still needs before it can run, in words, or null. A workflow that is turned on must have none of these. */
export function missingIn(step: Step, required: (ruleType: string) => { key: string; label: string }[]): string | null {
  const s = step.settings;
  switch (step.type) {
    case 'condition':
      return Array.isArray(s.conditions) && s.conditions.length ? null : 'add a condition';
    case 'set_variable':
      return text(s.key) ? null : 'name the variable';
    case 'set_field':
      return filled(s.fields) ? null : 'choose a field to change';
    case 'notification':
      return !filled(s.to) ? 'choose who to tell' : !text(s.text) ? 'write the message' : null;
    case 'task':
      return text(s.title) ? null : 'give the task a title';
    case 'approval':
      return filled(s.approvers) ? null : 'choose who approves';
    case 'loop': {
      if (!text(s.field)) return 'choose the field to match';
      if (!filled(s.value)) return 'say what the field must equal';
      const inner = (Array.isArray(s.steps) ? s.steps : []) as Step[];
      if (!inner.length) return 'choose who to tell for each record';
      for (const x of inner) {
        const m = missingIn({ ...x, settings: x?.settings ?? {} }, required);
        if (m) return m;
      }
      return null;
    }
    case 'rule': {
      if (!text(s.rule_type)) return 'choose a rule';
      const given = (s.settings ?? {}) as Record<string, unknown>;
      const gap = required(text(s.rule_type)).find((r) => !filled(given[r.key]));
      return gap ? `fill in “${gap.label}”` : null;
    }
    case 'goto':
      return text(s.state) ? null : 'choose the state';
    default:
      return null;
  }
}

const UNITS = ['minutes', 'hours', 'days'] as const;

/** Checks the states of a state-based workflow: names, one start (the first), an end, a way out of every other state, and that every move goes to a state that exists. */
export function validateStates(entity: WorkflowEntity, raw: unknown): State[] {
  if (!Array.isArray(raw) || !raw.length) throw new Error('Add at least one state');
  if (raw.length > 30) throw new Error('At most 30 states');
  const ids = raw.map((s) => String(s?.id ?? ''));
  if (ids.some((id) => !/^[A-Za-z0-9_-]{1,40}$/.test(id)) || new Set(ids).size !== ids.length) throw new Error('Every state needs its own id');
  const names = new Set<string>();
  const states = raw.map((s: Record<string, any>, i): State => {
    const name = text(s?.name).slice(0, 100);
    if (!name) throw new Error(`State ${i + 1} needs a name`);
    if (names.has(name.toLowerCase())) throw new Error(`There are two states called “${name}”`);
    names.add(name.toLowerCase());
    const final = s.final === true;
    const to = (v: unknown, what: string): string => {
      if (!ids.includes(String(v ?? ''))) throw new Error(`“${name}”: ${what} must go to one of the states`);
      if (v === s.id) throw new Error(`“${name}”: ${what} must go to another state`);
      return String(v);
    };
    const steps = validateSteps(entity, s.steps ?? []);
    const buttons = (Array.isArray(s.buttons) ? s.buttons : []).slice(0, 10).map((b: Record<string, any>, j: number): StateButton => {
      const label = text(b?.label).slice(0, 60);
      if (!label) throw new Error(`“${name}”: every button needs a name`);
      return { id: text(b?.id) || `b${j}`, label, to: to(b?.to, `the button “${label}”`), who: (Array.isArray(b?.who) ? b.who : []).map(String).slice(0, 50) };
    });
    if (new Set(buttons.map((b: StateButton) => b.id)).size !== buttons.length) throw new Error(`“${name}”: two buttons have the same id`);
    let timeout: State['timeout'] = null;
    if (s.timeout) {
      const amount = Number(s.timeout.amount);
      if (!Number.isInteger(amount) || amount < 1 || amount > 10_000 || !UNITS.includes(s.timeout.unit)) throw new Error(`“${name}”: the time limit must be 1 or more minutes, hours or days`);
      timeout = { amount, unit: s.timeout.unit, to: to(s.timeout.to, 'the time limit') };
    }
    for (const x of steps) {
      const goes = x.type === 'goto' ? x.settings.state : x.type === 'condition' ? x.settings.else_to : x.type === 'approval' ? x.settings.reject_to : null;
      if (goes) {
        if (final) throw new Error(`“${name}” is a final state, so “${x.name}” cannot leave it`);
        to(goes, `“${x.name}”`);
      } else if (x.type === 'goto' && final) throw new Error(`“${name}” is a final state, so “${x.name}” cannot leave it`);
    }
    if (final && (buttons.length || timeout)) throw new Error(`“${name}” is a final state: the workflow ends there, so it has no buttons or time limit`);
    if (!final && !buttons.length && !timeout && !steps.some((x) => x.type === 'goto')) throw new Error(`“${name}” has no way out: add a button, a time limit or a “Go to a state” block, or make it final`);
    return { id: String(s.id), name, final, steps, buttons, timeout };
  });
  if (states[0].final) throw new Error('The first state is where the workflow starts, so it cannot be final');
  if (!states.some((s) => s.final)) throw new Error('Mark at least one state as final, so the workflow can finish');
  return states;
}

export function validateSteps(entity: WorkflowEntity, steps: unknown): Step[] {
  if (!Array.isArray(steps)) throw new Error('Steps are a list');
  if (steps.length > 100) throw new Error('At most 100 steps');
  return steps.map((raw, i): Step => {
    const s = raw as Record<string, unknown>;
    const type = String(s?.type ?? '');
    if (!(STEP_TYPES as readonly string[]).includes(type)) throw new Error(`Step ${i + 1}: choose a block type`);
    const name = String(s?.name ?? STEP_LABELS[type as StepType]).slice(0, 200);
    const settings = s?.settings && typeof s.settings === 'object' ? (s.settings as Record<string, unknown>) : {};
    return { id: typeof s?.id === 'string' && s.id ? s.id : `s${i}`, type: type as StepType, name, settings };
  });
}
