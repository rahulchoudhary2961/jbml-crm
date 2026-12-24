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

export interface PlanRow {
  user_id: string;
  month: string;
  target_in_paise: number;
  target_deals: number | null;
  actual_in_paise: number;
  actual_deals: number;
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
