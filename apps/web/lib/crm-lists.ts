'use client';

import { useEffect, useState } from 'react';
import { api } from './api';

/** One value in a company's dropdown list (CRM-27). */
export interface ListItem {
  id: string;
  name: string;
  position: number;
  is_system: boolean;
  /** The name it came with; null for a value people added. */
  default_name?: string | null;
  /** How many records hold this value. */
  in_use: number;
}
export interface ListData {
  items: ListItem[];
  /** Values records hold that the list does not have, with how many records. */
  unlisted: { name: string; count: number }[];
}
export interface CrmLists {
  lists: Record<string, ListData>;
  max_items: number;
  max_name: number;
}

export type ListKey = 'source' | 'contact_type' | 'company_type' | 'industry' | 'company_size' | 'deal_type' | 'salutation' | 'call_result';

/** What each list is called on screen, and what it is for. */
export const LIST_INFO: Record<ListKey, { title: string; text: string }> = {
  source: { title: 'Lead sources', text: 'Where a lead or deal came from. Default sources can be renamed, not removed.' },
  contact_type: { title: 'Contact types', text: 'Customer, vendor, partner and your own.' },
  company_type: { title: 'Company types', text: 'Customer, vendor, partner, competitor and your own.' },
  industry: { title: 'Industries', text: 'The industry a company works in.' },
  company_size: { title: 'Company sizes', text: 'How many people work at the company.' },
  deal_type: { title: 'Deal types', text: 'Sale, service, rent and your own. Used to sort deals.' },
  salutation: { title: 'Salutations', text: 'Mr., Mrs., Dr. and so on, on leads and contacts.' },
  call_result: { title: 'Call results', text: 'What a person picks after a call: reached, no answer and so on.' },
};

// One request shared by every component on the page; refreshCrmLists() reloads it after the settings change.
let current: CrmLists | null = null;
let inflight: Promise<CrmLists> | null = null;
const listeners = new Set<(l: CrmLists) => void>();

function load(): Promise<CrmLists> {
  inflight ??= api<CrmLists>('/crm-lists')
    .then((l) => {
      current = l;
      listeners.forEach((fn) => fn(l));
      return l;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function refreshCrmLists() {
  return load();
}
/** Lets the settings screen hand over the lists it just saved, so other screens do not need another request. */
export function setCrmLists(l: CrmLists) {
  current = l;
  listeners.forEach((fn) => fn(l));
}

/** The company's dropdown lists, or null while loading. */
export function useCrmLists(): CrmLists | null {
  const [lists, setLists] = useState<CrmLists | null>(current);
  useEffect(() => {
    listeners.add(setLists);
    if (!current) void load().catch(() => {});
    return () => {
      listeners.delete(setLists);
    };
  }, []);
  return lists;
}

/** The names in one list, in order. Empty until the lists load. */
export function useListNames(list: ListKey): string[] {
  const lists = useCrmLists();
  return lists?.lists[list]?.items.map((i) => i.name) ?? [];
}
