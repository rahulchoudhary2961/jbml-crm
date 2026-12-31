/** Automation rules and triggers (CRM-44, CRM-45, CRM-36): what the API sends, and the words the screens use. */
import type { ChipTone } from '@/components/ui';

/** 'item' is an item of one of the company's own record types (CRM-47). */
export type AutoEntity = 'lead' | 'deal' | 'quote' | 'invoice' | 'item';
export type SettingType =
  | 'text' | 'textarea' | 'number' | 'money' | 'person' | 'people' | 'stage' | 'stages' | 'pipeline' | 'select' | 'bool' | 'fields'
  | 'product' | 'seller' | 'template' | 'form' | 'field' | 'date_offset' | 'record_type' | 'item_field'
  | 'variable' | 'variable_value' | 'operand';
/** A variable or constant of the company, as the pickers need it: what it holds is on its own tab. */
export type ValueType = 'text' | 'number' | 'integer' | 'money' | 'date' | 'datetime' | 'person' | 'bool';
export type Visibility = 'everywhere' | 'crm' | 'lead' | 'deal' | 'contact' | 'company' | 'quote' | 'invoice' | 'item';
export interface CompanyValue {
  id: string;
  kind: 'variable' | 'constant';
  name: string;
  type: ValueType;
  multiple: boolean;
  visibility: Visibility;
  record_type_id: string | null;
  description: string | null;
}
export const VALUE_TYPE: Record<ValueType, string> = {
  text: 'Text', number: 'Number', integer: 'Whole number', money: 'Amount (₹)', date: 'Date', datetime: 'Date and time', person: 'Person', bool: 'Yes or no',
};
export const isNumeric = (t: ValueType) => t === 'number' || t === 'integer' || t === 'money';
/** Those that can be used on this kind of record; `typeId` is an item's record type. The server checks the same. */
export const usableValues = (values: CompanyValue[] | undefined, entity: string, typeId: string | null = null): CompanyValue[] =>
  (values ?? []).filter((v) => v.visibility === 'everywhere' || (entity === 'item' ? v.visibility === 'item' && v.record_type_id === typeId : v.visibility === 'crm' || v.visibility === entity));
export interface Setting {
  key: string;
  label: string;
  type: SettingType;
  required?: boolean;
  options?: { value: string; label: string }[];
  hint?: string;
  default?: unknown;
}
export interface Def {
  type: string;
  kind: 'rule' | 'trigger';
  group: string;
  label: string;
  entities: AutoEntity[];
  status: 'ready' | 'provider' | 'coming' | 'unavailable';
  note?: string;
  settings: Setting[];
  returns?: string[];
  /** It only reads something for the rules after it. */
  helper?: boolean;
}
/** A field rules can read, the record's own or a custom one ("custom.<code>"). `options` are its choices. */
export interface FieldDef { key: string; label: string; type: string; editable?: boolean; options?: { id: string; name: string }[] }
export interface StageRow { key: string; name: string; semantic?: string; final?: boolean }
export interface Catalogue {
  rules: Def[];
  triggers: Def[];
  trigger_common: Setting[];
  operators: Record<string, string>;
  /** By kind of record; a record type's own are under "type:<id>". */
  fields: Record<string, FieldDef[]>;
  people: { id: string; name: string; role: string }[];
  pipelines: { id: string; name: string; is_default: boolean; stages: StageRow[] }[];
  stages: { lead: StageRow[]; quote: StageRow[]; invoice: StageRow[] };
  products: { id: string; name: string; price_in_paise: number }[];
  templates: { key: string; name: string; record_type: string }[];
  forms: { id: string; name: string }[];
  /** The company's own record types (CRM-47), for the rules that act on their items. */
  record_types: { id: string; name: string; stages: StageRow[] }[];
  values: CompanyValue[];
  stage_limit: number;
}
export interface Timing {
  kind: 'now' | 'delay' | 'date' | 'exact';
  amount?: number;
  unit?: 'minutes' | 'hours' | 'days';
  field?: string;
  direction?: 'before' | 'after';
  at?: string | null;
  exact?: string;
  work_hours?: boolean;
  owner_day?: boolean;
}
export interface Condition { field: string; op: string; value?: unknown; value2?: unknown }
export interface Item {
  /** Saved rules have an id; new ones a local key until saved. */
  id?: string;
  key: string;
  stage: string;
  kind: 'rule' | 'trigger';
  type: string;
  name: string;
  with_previous: boolean;
  settings: Record<string, any>;
  timing: Timing;
  conditions: Condition[][];
  run_as: string | null;
  run_as_name?: string | null;
  enabled: boolean;
  timing_text?: string | null;
  conditions_text?: string;
}
export interface Board {
  entity: AutoEntity;
  pipeline_id: string | null;
  stages: StageRow[];
  items: Item[];
  can_edit: boolean;
  can_test: boolean;
}
export interface Step {
  id: string;
  rule_id: string | null;
  rule_name: string;
  rule_type: string;
  status: 'pending' | 'waiting' | 'running' | 'done' | 'failed' | 'skipped' | 'stopped';
  run_at: string | null;
  message: string | null;
  error: string | null;
  finished_at: string | null;
  run_as_name: string | null;
}
export interface Run {
  id: string;
  stage: string | null;
  stage_name: string | null;
  source: 'stage' | 'trigger';
  status: 'active' | 'done' | 'stopped';
  stop_reason: string | null;
  started_at: string;
  steps: Step[];
}
export interface RecordAutomation {
  stage: string | null;
  stage_name: string | null;
  runs: Run[];
  not_run: { id: string; name: string; type: string }[];
  can_stop: boolean;
  can_restart: boolean;
}

export const ENTITY_LABEL: Record<AutoEntity, string> = { lead: 'Leads', deal: 'Deals', quote: 'Quotes', invoice: 'Invoices', item: 'Items' };

/** How a step's state reads on a record: done, failed, waiting, not run. */
export const STEP_STATE: Record<Step['status'], { label: string; tone: ChipTone }> = {
  done: { label: 'Done', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  waiting: { label: 'Waiting', tone: 'info' },
  running: { label: 'Running', tone: 'info' },
  pending: { label: 'Not run yet', tone: 'neutral' },
  skipped: { label: 'Skipped', tone: 'neutral' },
  stopped: { label: 'Stopped', tone: 'neutral' },
};

/** 15 Jan 2027, 10:00 IST. */
export function istTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(iso));
  const p = (t: string) => parts.find((x) => x.type === t)?.value ?? '';
  return `${p('day')} ${p('month')} ${p('year')}, ${p('hour')}:${p('minute')} IST`;
}

const plural = (n: number, u: string) => `${n} ${n === 1 ? u.replace(/s$/, '') : u}`;

/** The same words as the server: "Immediately", "After 3 days", "1 day before the close date at 10:00". */
export function timingText(t: Timing, fieldLabel: (f: string) => string): string {
  let s: string;
  if (t.kind === 'now') s = 'Immediately';
  else if (t.kind === 'delay') s = `After ${plural(t.amount ?? 0, t.unit ?? 'minutes')}`;
  else if (t.kind === 'exact') s = t.exact ? `On ${t.exact.replace('T', ' at ')}` : 'At an exact time';
  else {
    const what = fieldLabel(t.field ?? '').toLowerCase();
    s = (t.amount ?? 0) === 0 ? `On the ${what}` : `${plural(t.amount ?? 0, t.unit ?? 'days')} ${t.direction === 'before' ? 'before' : 'after'} the ${what}`;
    if (t.at) s += ` at ${t.at}`;
  }
  if (t.work_hours) s += ', in working hours';
  else if (t.owner_day) s += ", on the owner's working day";
  return s;
}

/** The short tag on a card, as in the design: TASK, BELL, DOC… */
export function tagOf(type: string, kind: 'rule' | 'trigger'): { tag: string; tone: ChipTone } {
  if (kind === 'trigger') return { tag: 'TRIGGER', tone: 'neutral' };
  if (['notify', 'comment', 'group_chat_create', 'group_chat_add', 'group_chat_send', 'direct_message'].includes(type)) return { tag: 'BELL', tone: 'warning' };
  if (['create_task', 'end_tasks', 'plan_activity', 'schedule_call', 'schedule_meeting'].includes(type)) return { tag: 'TASK', tone: 'info' };
  if (['create_document', 'create_from_source'].includes(type)) return { tag: 'DOC', tone: 'ai' };
  if (['change_responsible', 'change_observers'].includes(type)) return { tag: 'USER', tone: 'neutral' };
  if (['change_stage', 'change_pipeline', 'tunnel', 'wait_lead_stage', 'wait_deal_stage', 'pause'].includes(type)) return { tag: 'FLOW', tone: 'amber' };
  if (['edit_variable', 'math'].includes(type)) return { tag: 'VALUE', tone: 'neutral' };
  if (type.includes('product')) return { tag: 'ITEM', tone: 'success' };
  return { tag: 'CRM', tone: 'neutral' };
}

export const newKey = () => `n${Math.random().toString(36).slice(2, 10)}`;
