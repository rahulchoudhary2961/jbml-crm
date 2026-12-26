import { fill, fillSettings, fillText, type Scope } from '../automation/values.js';

/** automation/values.ts's {{...}} placeholders, plus a workflow's own variables ({{var.key}}) and who started the run
 * ({{actor.*}}, "the closer" in the izaaptech/CRM-46 example: the person who made the change that started the run). */
export type WorkflowScope = Scope & { var: Record<string, unknown>; actor?: Record<string, unknown> | null };

export const fillValue = (v: unknown, scope: WorkflowScope): unknown => fill(v, scope as unknown as Scope);
/** What people read (a title, a message): amounts in rupees, lists with commas, also when it is a single placeholder. */
export const fillWords = (v: unknown, scope: WorkflowScope): string => (typeof v === 'string' ? fillText(v, scope as unknown as Scope) : String((v as string | null | undefined) ?? ''));
export const fillRule = (settings: Record<string, unknown>, scope: WorkflowScope): Record<string, any> => fillSettings(settings, scope as unknown as Scope);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** People in a setting: ids, a variable or constant that holds people, or the tokens "owner", "actor" (who started the run) and "me" (who the step acts as). */
export function peopleValue(v: unknown, scope: WorkflowScope, who: string): string[] {
  const raw = Array.isArray(v) ? v : typeof v === 'string' && v ? v.split(',') : [];
  const owner = (scope.owner as { id?: string } | null)?.id ?? null;
  const actor = (scope.actor as { id?: string } | null)?.id ?? null;
  return [
    ...new Set(
      raw
        .flatMap((p) => (typeof p === 'string' && p.includes('{{') ? [fillValue(p.trim(), scope)].flat() : [p]))
        .filter((p) => p !== null && p !== undefined)
        .map((p) => String(p as string).trim())
        .map((p) => (p === 'owner' ? owner : p === 'actor' ? actor : p === 'me' ? who : p))
        .filter((p): p is string => typeof p === 'string' && UUID.test(p))
    ),
  ];
}

/** A due date from a block's "due in" setting: { amount, unit }, counted from when the block runs. */
export function offsetFrom(now: Date, offset: unknown): Date {
  const o = (offset ?? {}) as { amount?: unknown; unit?: unknown };
  const n = Number(o.amount ?? 1);
  const ms = o.unit === 'minutes' ? 60_000 : o.unit === 'hours' ? 3_600_000 : 86_400_000;
  return new Date(now.getTime() + (Number.isFinite(n) && n >= 0 ? n : 1) * ms);
}
