import { BadRequestException } from '@nestjs/common';
import { UUID } from './task-access.js';

export const TASK_STATUSES = ['new', 'in_progress', 'waiting', 'review', 'done'] as const;
export const TASK_PRIORITIES = ['low', 'normal', 'high'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const RELATED_TABLES = { lead: 'leads', deal: 'deals', contact: 'contacts', company: 'companies', invoice: 'invoices' } as const;
/** SQL for the name of a linked record, in the person's own scope: a record out of reach has none. */
export const RELATED_NAME = `CASE t.related_type
  WHEN 'lead' THEN (SELECT crm_lead_name(x.name, x.first_name, x.last_name, x.salutation, x.company_name) FROM leads x WHERE x.id = t.related_id)
  WHEN 'deal' THEN (SELECT x.name FROM deals x WHERE x.id = t.related_id)
  WHEN 'contact' THEN (SELECT crm_person_name(x.first_name, x.last_name, x.salutation) FROM contacts x WHERE x.id = t.related_id)
  WHEN 'company' THEN (SELECT x.name FROM companies x WHERE x.id = t.related_id)
  WHEN 'invoice' THEN (SELECT x.invoice_number FROM invoices x WHERE x.id = t.related_id) END`;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const bad = (m: string): never => { throw new BadRequestException(m); };

export function oneOf<T extends readonly string[]>(value: unknown, allowed: T, field: string): T[number] {
  if (typeof value !== 'string' || !allowed.includes(value)) bad(`${field} must be one of: ${allowed.join(', ')}`);
  return value as T[number];
}
export function cleanTitle(v: unknown): string {
  if (typeof v !== 'string' || !v.trim()) bad('title is required');
  if ((v as string).trim().length > 500) bad('title is too long (500 characters at most)');
  return (v as string).trim();
}
export function cleanMoment(v: unknown, field = 'deadline'): string | null {
  if (v === null || v === '' || v === undefined) return null;
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) bad(`${field} must be an ISO date-time, e.g. 2026-12-04T18:00:00+05:30`);
  return new Date(v as string).toISOString();
}
export function cleanDay(v: unknown, field: string): string | null {
  if (v === null || v === '' || v === undefined) return null;
  if (typeof v !== 'string' || !DATE.test(v) || Number.isNaN(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) bad(`${field} must be a date, e.g. 2026-12-04`);
  return v as string;
}
export function cleanTags(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((t) => typeof t !== 'string')) bad('tags must be a list of words');
  return [...new Set((v as string[]).map((t) => t.trim().slice(0, 50)).filter(Boolean))].slice(0, 20);
}
export function cleanIds(v: unknown, field: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !UUID.test(x))) bad(`${field} must be a list of ids`);
  return [...new Set(v as string[])];
}
export function cleanId(v: unknown, field: string): string | null {
  if (v === null || v === '' || v === undefined) return null;
  if (typeof v !== 'string' || !UUID.test(v)) bad(`${field} is not a known id`);
  return v as string;
}
export function cleanInt(v: unknown, field: string, min: number, max: number): number | null {
  if (v === null || v === '' || v === undefined) return null;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) bad(`${field} must be a whole number from ${min} to ${max.toLocaleString('en-IN')}`);
  return v as number;
}
export function cleanText(v: unknown, field: string, max: number): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') bad(`${field} must be text`);
  const s = (v as string).trim();
  if (s.length > max) bad(`${field} is too long (${max.toLocaleString('en-IN')} characters at most)`);
  return s || null;
}

const FLAGS = ['needs_approval', 'require_result', 'allow_deadline_change', 'deadline_reason_required', 'skip_weekends', 'auto_complete', 'track_time', 'is_milestone', 'in_scrum'] as const;

/** The plain columns of a task that a form may send, checked. Fields that touch other tables (people, project, status, links) are the service's. */
export function cleanFields(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const has = (k: string) => body[k] !== undefined;
  if (has('title')) out.title = cleanTitle(body.title);
  if (has('description')) out.description = cleanText(body.description, 'description', 50_000);
  if (has('priority')) out.priority = oneOf(body.priority, TASK_PRIORITIES, 'priority');
  if (has('deadline')) out.deadline = cleanMoment(body.deadline);
  if (has('deadline_max_date')) out.deadline_max_date = cleanMoment(body.deadline_max_date, 'deadline_max_date');
  if (has('deadline_max_changes')) out.deadline_max_changes = cleanInt(body.deadline_max_changes, 'The number of deadline changes', 1, 100);
  if (has('tags')) out.tags = cleanTags(body.tags);
  if (has('time_estimate_minutes')) out.time_estimate_minutes = cleanInt(body.time_estimate_minutes, 'Planned time in minutes', 1, 600_000);
  if (has('story_points')) out.story_points = cleanInt(body.story_points, 'Story points', 0, 1000);
  if (has('plan_start')) out.plan_start = cleanDay(body.plan_start, 'plan_start');
  if (has('plan_end')) out.plan_end = cleanDay(body.plan_end, 'plan_end');
  for (const f of FLAGS) {
    if (!has(f)) continue;
    if (typeof body[f] !== 'boolean') bad(`${f} must be true or false`);
    out[f] = body[f];
  }
  return out;
}
export const FIELD_KEYS = ['title', 'description', 'priority', 'deadline', 'deadline_max_date', 'deadline_max_changes', 'tags', 'time_estimate_minutes', 'story_points', 'plan_start', 'plan_end', ...FLAGS];

export type ChecklistInput = { name: string; items: { text: string; is_done: boolean; is_important: boolean; assignee_id: string | null; items: { text: string; is_done: boolean; is_important: boolean; assignee_id: string | null }[] }[] };
export const MAX_CHECKLISTS = 20;
export const MAX_ITEMS = 300;
/** Checklists as a form, a template or a copy gives them: a list of names each with items, or the short form, a list of texts. */
export function cleanChecklists(short: unknown, full: unknown): ChecklistInput[] {
  const item = (raw: any, sub: boolean): any => {
    const text = cleanText(typeof raw === 'string' ? raw : raw?.text, 'A checklist item', 1000);
    if (!text) return null;
    return {
      text, is_done: raw?.is_done === true, is_important: raw?.is_important === true, assignee_id: cleanId(raw?.assignee_id, 'assignee_id'),
      items: sub || !Array.isArray(raw?.items) ? [] : raw.items.map((x: unknown) => item(x, true)).filter(Boolean),
    };
  };
  const lists: ChecklistInput[] = [];
  if (Array.isArray(short) && short.length) lists.push({ name: 'Checklist', items: short.map((x) => item(x, false)).filter(Boolean) });
  if (Array.isArray(full)) for (const [i, l] of full.entries()) lists.push({ name: cleanText(l?.name, 'The checklist name', 200) ?? `Checklist ${i + 1}`, items: (Array.isArray(l?.items) ? l.items : []).map((x: unknown) => item(x, false)).filter(Boolean) });
  if (lists.length > MAX_CHECKLISTS) bad(`A task can have at most ${MAX_CHECKLISTS} checklists`);
  if (lists.reduce((n, l) => n + l.items.reduce((m, x) => m + 1 + x.items.length, 0), 0) > MAX_ITEMS) bad(`A task can have at most ${MAX_ITEMS} checklist items`);
  return lists.filter((l) => l.items.length || full !== undefined);
}

export const historyValue = (v: unknown): string | null =>
  v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v as string | number | boolean);
