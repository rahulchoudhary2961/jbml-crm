import { RULES, type FieldDef } from '../automation/catalogue.js';
import { isWorkflowEntity, type WorkflowEntity } from './records.js';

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

/** The blocks a loop can hold: each acts on one record and is done at once. */
export const LOOP_STEP_TYPES = ['task', 'notification', 'set_field'] as const;
export const canLoop = (type: string) => (LOOP_STEP_TYPES as readonly string[]).includes(type);
/** How many blocks one loop may hold. On up to 100 records its one job still ends long before it would be taken for lost. */
export const LOOP_STEPS_MAX = 20;
/** The blocks inside a loop; none for any other block. */
export const innerSteps = (step: Step): Step[] => (step.type === 'loop' && Array.isArray(step.settings.steps) ? (step.settings.steps as Step[]) : []);
/** The kind of record a loop goes through: the one chosen, else the workflow's own. */
export const loopOver = (step: Step, entity: WorkflowEntity): unknown => step.settings.source_entity || entity;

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
const ruleOf = (step: Step) => RULES.find((r) => r.type === text(step.settings.rule_type));

/** What to call a block in a message: its name, or its kind when it has none. */
export const called = (step: Step) => `“${text(step.name) || STEP_LABELS[step.type] || step.type || 'A block'}”`;

/** What a block still needs before it can run, in words, or null. A loop's own blocks are looked at by problemIn. */
export function missingIn(step: Step): string | null {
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
      const n = innerSteps(step).length;
      return !n ? 'add a block to run on each record' : n > LOOP_STEPS_MAX ? `a loop can hold ${LOOP_STEPS_MAX} blocks, and this one has ${n}` : null;
    }
    case 'rule': {
      if (!text(s.rule_type)) return 'choose a rule';
      const given = (s.settings ?? {}) as Record<string, unknown>;
      const gap = ruleOf(step)?.settings.find((r) => r.required && !filled(given[r.key]));
      return gap ? `fill in “${gap.label}”` : null;
    }
    case 'goto':
      return text(s.state) ? null : 'choose the state';
    default:
      return null;
  }
}

/** What the company has, to check a workflow against: the fields of each kind of record it touches, and everyone who is or was a member. */
export type Known = { fields: Partial<Record<WorkflowEntity, FieldDef[]>>; people: { id: string; name: string; active: boolean }[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const picked = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map((x) => String(x as string).trim()).filter(Boolean);

/** Who of the people chosen is not here any more, in words, or null. "owner" and the other tokens always stand for someone who is. */
export function leftIn(v: unknown, known: Known): string | null {
  for (const id of picked(v).filter((x) => UUID.test(x))) {
    const p = known.people.find((m) => m.id === id);
    if (!p) return 'someone chosen there is not in this company: choose again';
    if (!p.active) return `${p.name} is no longer an active member of this company: choose someone else`;
  }
  return null;
}

/** The first field a block sets that it cannot, in words, or null. */
function wrongField(set: unknown, fields: FieldDef[], known: Known): string | null {
  for (const [key, v] of Object.entries((set ?? {}) as object)) {
    const f = fields.find((x) => x.key === key);
    if (!f) return key.startsWith('custom.') ? 'a field it changes is no longer there: take it out' : `there is no field “${key}” to change`;
    if (!f.editable) return `“${f.label}” cannot be changed by this block: take it out`;
    const left = f.type === 'person' ? leftIn(v, known) : null;
    if (left) return `“${f.label}”: ${left}`;
  }
  return null;
}

/**
 * Why a block cannot run as it is, in words, or null: something is missing, a field is not there (any more), or a person it names has left.
 * A loop's own blocks are checked too, for the kind of record it goes through. A workflow that is turned on must have none of these.
 */
export function problemIn(step: Step, entity: WorkflowEntity, known: Known): string | null {
  const s = step.settings;
  const first = missingIn(step) ?? leftIn(s.run_as, known);
  if (first) return first;
  switch (step.type) {
    case 'set_field':
      return wrongField(s.fields, known.fields[entity] ?? [], known);
    case 'notification':
      return leftIn(s.to, known);
    case 'task':
      return leftIn(s.responsible, known) ?? leftIn(s.observers, known);
    case 'approval':
      return leftIn(s.approvers, known);
    case 'rule': {
      // A rule goes on with whoever is left of several people. It cannot run once nobody is.
      const given = (s.settings ?? {}) as Record<string, unknown>;
      for (const r of ruleOf(step)?.settings ?? []) {
        if (r.type !== 'person' && r.type !== 'people') continue;
        const chosen = picked(given[r.key]);
        const left = chosen.some((id) => !leftIn(id, known)) ? null : leftIn(chosen, known);
        if (left) return `“${r.label}”: ${left}`;
      }
      return null;
    }
    case 'loop': {
      const over = loopOver(step, entity);
      const fields = isWorkflowEntity(over) ? known.fields[over] : undefined;
      if (!fields) return 'choose which records to go through';
      const by = fields.find((f) => f.key === s.field);
      if (!by) return 'the field it matches on is no longer there: choose another';
      // One value per record is matched: a field with many choices, or an exact moment, cannot be.
      if (by.type === 'list' || by.type === 'datetime') return `it cannot match on “${by.label}”: choose another field`;
      for (const x of innerSteps(step)) {
        const p = canLoop(x.type) ? problemIn(x, over as WorkflowEntity, known) : 'this kind of block cannot run inside a loop: remove it';
        if (p) return `${called(x)}: ${p}`;
      }
      return null;
    }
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

/** Gives every block an id of its own: the designer tells blocks apart by it, and a file may repeat one or leave it out. */
function withIds<T extends { id: string }>(steps: T[]): T[] {
  const taken = new Set<string>();
  return steps.map((s, i) => {
    let id = s.id || `s${i}`;
    while (taken.has(id)) id = `${id}_${i}`;
    taken.add(id);
    return { ...s, id };
  });
}

/** A loop's own blocks. One that cannot run there is kept, so an imported workflow loses nothing: turning the workflow on is what refuses it (problemIn). */
function validateInner(raw: unknown): Step[] {
  const list = (Array.isArray(raw) ? raw : []).filter((x) => x && typeof x === 'object') as Record<string, unknown>[];
  if (list.length > 100) throw new Error('At most 100 steps');
  return withIds(
    list.map((x) => {
      const type = String(x.type ?? '') as StepType;
      const settings = x.settings && typeof x.settings === 'object' && !Array.isArray(x.settings) ? (x.settings as Record<string, unknown>) : {};
      return { ...x, id: typeof x.id === 'string' ? x.id : '', type, name: String(x.name ?? STEP_LABELS[type] ?? type).slice(0, 200), settings };
    })
  );
}

export function validateSteps(entity: WorkflowEntity, steps: unknown): Step[] {
  if (!Array.isArray(steps)) throw new Error('Steps are a list');
  if (steps.length > 100) throw new Error('At most 100 steps');
  return withIds(
    steps.map((raw, i): Step => {
      const s = raw as Record<string, unknown>;
      const type = String(s?.type ?? '');
      if (!(STEP_TYPES as readonly string[]).includes(type)) throw new Error(`Step ${i + 1}: choose a block type`);
      const name = String(s?.name ?? STEP_LABELS[type as StepType]).slice(0, 200);
      const settings = s?.settings && typeof s.settings === 'object' ? (s.settings as Record<string, unknown>) : {};
      const step: Step = { id: typeof s?.id === 'string' && s.id ? s.id : `s${i}`, type: type as StepType, name, settings };
      // Written down, so the designer, the checks and the engine all mean the same records by it.
      if (type === 'loop') step.settings = { ...settings, source_entity: loopOver(step, entity), steps: validateInner(settings.steps) };
      return step;
    })
  );
}
