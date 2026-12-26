// Reports client (CRM-43): types for funnels, reports per person, the sales plan and scheduled emails.

export interface FunnelRow {
  id: string;
  name: string;
  position: number;
  count: number;
  value_in_paise: number;
}
export interface Funnel {
  kind: 'leads' | 'deals';
  mode: 'classic' | 'conversion';
  period: { from: string; to: string };
  pipeline: { id: string; name: string } | null;
  stages: FunnelRow[];
  won: { count: number; value_in_paise: number };
  lost: { count: number; value_in_paise: number };
  /** All the records in this funnel, each counted once. */
  total: number;
  /** Those that closed without ever being in an open stage. */
  direct: number;
}

export interface PersonRow {
  owner_id: string | null;
  leads_new: number;
  leads_converted: number;
  leads_lost: number;
  deals_new: number;
  deals_won: number;
  deals_won_value_in_paise: number;
  deals_lost: number;
  activities_created: number;
  activities_completed: number;
  activities_overdue: number;
}

export type PlanPeriod = 'month' | 'quarter' | 'half' | 'year';
export type PlanBy = 'person' | 'pipeline' | 'company';
export const PLAN_PERIOD: Record<PlanPeriod, string> = { month: 'Month', quarter: 'Quarter', half: 'Half-year', year: 'Year' };
export const PLAN_BY: Record<PlanBy, string> = { person: 'Person', pipeline: 'Pipeline', company: 'Whole company' };
/** One line of the sales plan; id is null for the whole company. */
export interface PlanLine {
  id: string | null;
  name: string;
  target_in_paise: number;
  target_deals: number | null;
  actual_in_paise: number;
  actual_deals: number;
}
const PLAN_MONTHS: Record<PlanPeriod, number> = { month: 1, quarter: 3, half: 6, year: 12 };
const shiftMonths = (day: string, n: number) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 10);
/** The first day of the period a date is in (as the API's planStart): half-years and years start in April, with the financial year. */
export function planStart(period: PlanPeriod, day: string): string {
  const sinceApril = (Number(day.slice(5, 7)) + 8) % 12;
  return shiftMonths(day, -(sinceApril % PLAN_MONTHS[period]));
}
/** Four periods back to four ahead of today, and the chosen one if it is further away. */
export function planPeriods(period: PlanPeriod, chosen: string, today: string): string[] {
  const now = planStart(period, today);
  const near = Array.from({ length: 9 }, (_, i) => shiftMonths(now, (i - 4) * PLAN_MONTHS[period]));
  return [...new Set([...near, chosen])].sort();
}
/** "Apr 2026", "Apr–Jun 2026", "Oct 2026 – Mar 2027", "2026–27". */
export function periodName(period: PlanPeriod, start: string): string {
  if (period === 'month') return monthName(start.slice(0, 7));
  const y = start.slice(0, 4);
  if (period === 'year') return `${y}–${String(Number(y) + 1).slice(2)}`;
  const end = shiftMonths(start, PLAN_MONTHS[period] - 1);
  const m = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' });
  return end.slice(0, 4) === y ? `${m(start)}–${m(end)} ${y}` : `${m(start)} ${y} – ${m(end)} ${end.slice(0, 4)}`;
}

export interface Schedule {
  id: string;
  owner_id: string;
  name: string;
  report: 'dashboard' | 'leads_funnel' | 'deals_funnel' | 'people' | 'sales_plan';
  period: 'last_7_days' | 'last_30_days' | 'this_month' | 'last_month' | 'this_fy';
  pipeline_id: string | null;
  weekday: number;
  send_time: string;
  recipient_ids: string[];
  enabled: boolean;
  last_run: { status: 'claimed' | 'sent' | 'failed'; slot: string; recipients: number; error: string | null; claimed_at: string } | null;
}

export const REPORT_LABEL: Record<Schedule['report'], string> = {
  dashboard: 'Sales dashboard',
  leads_funnel: 'Lead funnel',
  deals_funnel: 'Deal funnel',
  people: 'Reports per person',
  sales_plan: 'Sales plan',
};
export const SCHEDULE_PERIOD_LABEL: Record<Schedule['period'], string> = {
  last_7_days: 'Last 7 days',
  last_30_days: 'Last 30 days',
  this_month: 'This month',
  last_month: 'Last month',
  this_fy: 'This financial year',
};
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** "2026-12" -> "Dec 2026". */
export const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
