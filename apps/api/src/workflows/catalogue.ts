import type { WorkflowEntity } from './records.js';

/** The blocks a workflow (CRM-46) can hold. 'rule' runs any "ready" phase 7 automation rule by type, so sending email, changing
 * the responsible person, creating CRM items and the rest of the catalogue in automation/catalogue.ts never need reimplementing
 * here. pause and the two "wait for stage" rules are excluded: this module's own 'wait' block (and its sequential, not staged,
 * flow) replaces them. */
export const STEP_TYPES = ['condition', 'set_variable', 'set_field', 'notification', 'task', 'approval', 'wait', 'loop', 'rule'] as const;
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
};

export const START_MODES = ['create', 'change', 'manual'] as const;
export type StartMode = (typeof START_MODES)[number];

/** A short, human value: a constant, {{record.field}} / {{var.key}} / {{owner.name}}, or "now + 2 days" for a date. */
export type Value = string | number | boolean | null | { amount: number; unit: 'minutes' | 'hours' | 'days' } | undefined;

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
