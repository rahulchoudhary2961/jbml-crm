/** Workflows (CRM-46): what the API sends, and the words the designer screen uses. */
import type { Condition, FieldDef } from './automation';

export type WorkflowEntity = 'lead' | 'deal' | 'contact' | 'company' | 'quote' | 'invoice';
export const ENTITIES: { id: WorkflowEntity; label: string }[] = [
  { id: 'lead', label: 'Leads' },
  { id: 'deal', label: 'Deals' },
  { id: 'contact', label: 'Contacts' },
  { id: 'company', label: 'Companies' },
  { id: 'quote', label: 'Quotes' },
  { id: 'invoice', label: 'Invoices' },
];

export type StepType = 'condition' | 'set_variable' | 'set_field' | 'notification' | 'task' | 'approval' | 'wait' | 'loop' | 'rule' | 'goto';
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
export const STEP_HINTS: Record<StepType, string> = {
  condition: 'Goes on only if the record meets this. Otherwise the workflow ends here.',
  set_variable: 'Saves a value under a name, for later blocks to use.',
  set_field: 'Changes a field on the record.',
  notification: 'Tells someone, inside the app.',
  task: 'Creates a task, with a responsible person and observers.',
  approval: 'Waits for one person, or several in turn, to decide.',
  wait: 'Pauses the workflow for a while.',
  loop: 'Goes through every matching record, up to 100 of them.',
  rule: 'Runs one of the rules from the Automation page.',
  goto: 'Moves the record to another state. Blocks after this one do not run.',
};

export interface Step {
  id: string;
  type: StepType;
  name: string;
  settings: Record<string, unknown>;
}

/** A button people press to leave a state. `who` empty: anyone who can edit the record. */
export interface StateButton { id: string; label: string; to: string; who: string[] }
/** One state of a state-based workflow: its blocks run when a record enters it. */
export interface WorkflowState {
  id: string;
  name: string;
  final: boolean;
  steps: Step[];
  buttons: StateButton[];
  timeout: { amount: number; unit: 'minutes' | 'hours' | 'days'; to: string } | null;
}

export interface RuleDef { type: string; label: string; group: string; entities: WorkflowEntity[]; settings: { key: string; label: string; type: string }[] }
export interface Catalogue {
  step_types: { type: StepType; label: string }[];
  start_modes: ('create' | 'change' | 'manual')[];
  entities: WorkflowEntity[];
  fields: Record<WorkflowEntity, FieldDef[]>;
  operators: Record<string, string>;
  rules: RuleDef[];
  people: { id: string; name: string }[];
}

export interface Workflow {
  id: string;
  entity: WorkflowEntity;
  name: string;
  description: string | null;
  start_mode: 'create' | 'change' | 'manual';
  start_fields: string[];
  start_conditions: Condition[][];
  kind: 'sequential' | 'states';
  steps: Step[];
  states: WorkflowState[];
  variables: { key: string; label?: string; value?: unknown }[];
  run_as: string | null;
  enabled: boolean;
  active_runs?: number;
  created_at: string;
  updated_at: string;
}

export interface RunStep {
  id: string;
  step_index: number;
  /** 'button' and 'timeout' are how a run left a state, not blocks. */
  step_type: StepType | 'button' | 'timeout';
  step_name: string;
  state_name: string | null;
  status: string;
  message: string | null;
  error: string | null;
  run_at: string | null;
  approvals: { status: 'pending' | 'approved' | 'rejected'; name: string | null; comment: string | null }[];
}

/** The Workflows box on a record. */
export interface RecordWorkflows { runs: WorkflowRun[]; manual: { id: string; name: string }[]; can_run: boolean }

export interface MyApproval { id: string; workflow_name: string; step_name: string; entity: WorkflowEntity; record_id: string; record_name: string; created_at: string }

type Tone = 'success' | 'info' | 'danger' | 'neutral' | 'warning';
export const RUN_STATE: Record<WorkflowRun['status'], { label: string; tone: Tone }> = {
  active: { label: 'Running', tone: 'info' },
  done: { label: 'Finished', tone: 'success' },
  stopped: { label: 'Stopped', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'danger' },
};
export const STEP_STATE: Record<string, { label: string; tone: Tone }> = {
  pending: { label: 'Next', tone: 'neutral' },
  waiting: { label: 'Waiting', tone: 'warning' },
  running: { label: 'Running', tone: 'info' },
  done: { label: 'Done', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  skipped: { label: 'Skipped', tone: 'neutral' },
  stopped: { label: 'Stopped', tone: 'neutral' },
};

export interface WorkflowRun {
  id: string;
  workflow_id: string | null;
  workflow_name: string;
  entity?: WorkflowEntity;
  record_id?: string;
  status: 'active' | 'done' | 'stopped' | 'failed';
  cursor: number;
  stop_reason: string | null;
  started_at: string;
  finished_at: string | null;
  record_name?: string | null;
  /** Where a state-based run is now, and the buttons I may press there. */
  state?: string | null;
  state_name?: string | null;
  buttons?: { id: string; label: string; to: string }[];
  steps?: RunStep[];
  waiting_on?: string | null;
}

/** The page that opens a record. */
export const recordHref = (entity: WorkflowEntity, id: string) =>
  ({ lead: `/leads?open=${id}`, deal: `/deals/${id}`, contact: `/contacts?open=${id}`, company: `/contacts?company=${id}`, quote: `/invoices?open=${id}`, invoice: `/invoices?open=${id}` })[entity];

export const newKey = () => `s${Math.random().toString(36).slice(2, 10)}`;

export const emptyStep = (type: StepType): Step => ({ id: newKey(), type, name: STEP_LABELS[type], settings: {} });
