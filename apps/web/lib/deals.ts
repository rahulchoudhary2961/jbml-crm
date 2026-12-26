// Deals client types and helpers (CRM-06, CRM-07).

export interface Stage {
  id: string;
  name: string;
  position: number;
  win_probability: number | null;
  required_fields: string[];
  /** A chip colour chosen for the stage (CRM-27); null means none. */
  color?: string | null;
  /** The name a default stage came with; null for one people added. */
  default_name?: string | null;
}
export interface Pipeline {
  id: string;
  name: string;
  is_default: boolean;
  open_deals?: number;
  stages?: Stage[];
  /** What this person may do with deals in the pipeline (CRM-36): none, own, shared or all; add is none or all. */
  access?: { read: string; add: string; edit: string; delete: string };
}
/** How a deal's repeat label reads (CRM-30). */
export const REPEAT_LABEL = { deal: 'Repeat deal', enquiry: 'Repeat enquiry' } as const;

export interface Deal {
  id: string;
  name: string;
  description: string | null;
  pipeline_id: string;
  stage_id: string | null;
  /** Minor units of `currency` (paise for INR, CRM-42). */
  value: number | null;
  currency?: string;
  /** The value in paise as totals count it: a closed deal at its closing day's rate, an open one at today's. */
  value_inr?: number | null;
  win_probability: number;
  expected_close_date: string | null;
  owner_id: string | null;
  contact_id: string | null;
  contact_name: string | null;
  company_id: string | null;
  company_name: string | null;
  company_gstin?: string | null;
  /** Where the deal came from, like the lead's source. */
  source?: string | null;
  /** The lead this deal was converted from (CRM-05). */
  lead_id?: string | null;
  deal_type?: string | null;
  /** CRM-30: 'deal' when the client already had a won deal, 'enquiry' when it came from a repeat lead before any win. */
  repeat_kind?: 'deal' | 'enquiry' | null;
  /** CRM-32: set by the server for an open deal, so the board's chips and filters agree with each other and with the company's window. */
  has_incoming?: boolean;
  is_current?: boolean;
  is_overdue?: boolean;
  is_idle?: boolean;
  /** Set while a new incoming item or a comment from someone else waits for the owner. */
  attention_at?: string | null;
  /** CRM-33: the earliest deadline among the deal's open to-dos, and its Activities column (null for a deal no longer open). */
  next_deadline?: string | null;
  /** Whether this person may change the deal (CRM-34 inline edit), by the database's own rule. */
  can_edit?: boolean;
  deadline_bucket?: string | null;
  /** Custom field values by field code (ADM-13). */
  custom?: Record<string, unknown>;
  contact_phone: string | null;
  contact_email: string | null;
  status: 'open' | 'won' | 'lost';
  lost_reason: string | null;
  created_at: string;
  updated_at: string;
}

export const REQUIRABLE: Record<string, string> = {
  value: 'Deal value',
  expected_close_date: 'Expected close date',
  contact_id: 'Contact',
  owner_id: 'Owner',
};

/** ₹ amount from paise with Indian grouping: 15000000 -> "₹1,50,000". */
export function rupees(paise: number | null | undefined): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format((paise ?? 0) / 100);
}

/** "1,50,000" or "1500.50" -> paise; null when blank or invalid. */
export function parseRupees(input: string): number | null {
  const cleaned = input.replace(/[₹,\s]/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

/** "2026-12-31" -> "31 Dec 2026". */
export function formatDay(day: string | null | undefined): string {
  if (!day) return '—';
  const [y, m, d] = day.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
