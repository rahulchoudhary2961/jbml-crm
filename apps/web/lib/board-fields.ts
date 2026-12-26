'use client';

import { useEffect, useState } from 'react';
import { api } from './api';

/** The kinds of record that have a board. */
export type BoardEntity = 'lead' | 'deal' | 'quote' | 'invoice' | `type:${string}`;
interface Lists {
  quick: string[] | null;
  card: string[] | null;
}
/** The fields of a board's quick form and cards (ADM-13): the ones that count for this person, their own, and everyone's. null: never chosen. */
export interface BoardFields extends Lists {
  mine: Lists;
  standard: Lists;
  fields: { quick: string[]; card: string[] };
  can_own: boolean;
  can_standard: boolean;
}

/** The standard fields as they read on the forms and cards. Must cover the keys the API lists. */
export const BOARD_LABELS: Record<string, string> = {
  phone: 'Phone', email: 'Email', company_name: 'Company', title: 'Designation', city: 'City', source: 'Source', expected_value: 'Expected value', gstin: 'GSTIN',
  owner_id: 'Owner', notes: 'Notes', next_deadline: 'Next to-do', last_activity_at: 'Last activity', created_at: 'Created', updated_at: 'Changed', utm_campaign: 'UTM campaign',
  value: 'Value', contact_id: 'Contact', company_id: 'Company', contact_phone: 'Contact’s phone', contact_email: 'Contact’s email', win_probability: 'Win probability',
  expected_close_date: 'Expected close date', start_date: 'Start date', deal_type: 'Deal type', description: 'Description',
  bill_to_name: 'Customer', total_in_paise: 'Total', paid_amount_in_paise: 'Paid', due_in_paise: 'Still to pay', invoice_date: 'Date', due_date: 'Due date', amount_in_paise: 'Amount',
};
/** What each quick form asks for besides the name until somebody chooses. */
const QUICK: Record<string, string[]> = { lead: ['phone'], deal: ['value', 'contact_id'], item: ['amount_in_paise'] };
/** What the cards show until somebody chooses: ticked at first in the settings, so a choice starts from what is on screen. */
const CARD: Record<string, string[]> = {
  lead: ['company_name', 'phone', 'expected_value', 'owner_id'],
  deal: ['company_id', 'contact_id', 'value', 'expected_close_date', 'owner_id'],
  quote: ['bill_to_name', 'total_in_paise', 'due_date'],
  invoice: ['bill_to_name', 'total_in_paise', 'due_date', 'paid_amount_in_paise'],
  item: ['owner_id', 'amount_in_paise'],
};
export const builtIn = (entity: BoardEntity, kind: 'quick' | 'card') => (kind === 'quick' ? QUICK : CARD)[entity.startsWith('type:') ? 'item' : entity] ?? [];

// One request per kind of record, shared by the board, its forms and the settings.
const cache = new Map<string, BoardFields>();
const listeners = new Set<() => void>();
const put = (entity: BoardEntity, b: BoardFields) => {
  cache.set(entity, b);
  listeners.forEach((l) => l());
  return b;
};

/** Saves for this person ('me') or for everyone ('standard'); null goes back to what would show without the choice. */
export const saveBoardFields = async (entity: BoardEntity, scope: 'me' | 'standard', lists: Partial<Lists>) =>
  put(entity, await api<BoardFields>(`/board-fields/${scope}`, { method: 'PUT', body: { entity, ...lists } }));

/** The board's fields, or null while they load (the board then shows its built-in cards). Not asked for until `on`. */
export function useBoardFields(entity: BoardEntity, on = true): BoardFields | null {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    // Asked for again each time a board opens, so a new default for everyone arrives; the cards keep what they have meanwhile.
    if (on) void api<BoardFields>(`/board-fields?entity=${entity}`).then((b) => put(entity, b)).catch(() => {});
    return () => {
      listeners.delete(l);
    };
  }, [entity, on]);
  return cache.get(entity) ?? null;
}
