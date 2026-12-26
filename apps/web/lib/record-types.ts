'use client';

import { useEffect, useState } from 'react';
import { Briefcase, Calendar, ClipboardList, FileText, Flag, Package, Shield, Star, Truck, Wrench, type LucideIcon } from 'lucide-react';
import type { ChipTone } from '@/components/ui';
import { api } from './api';

export type Level = 'none' | 'own' | 'shared' | 'all';
export type Action = 'read' | 'add' | 'edit' | 'delete' | 'export' | 'import';
export type Semantic = 'open' | 'won' | 'lost';

/** A stage of a company's own record type (CRM-47). */
export interface TypeStage {
  id: string;
  name: string;
  position: number;
  color: ChipTone | null;
  semantic: Semantic;
}
/** A company's own record type ("smart process"), with what the signed-in person may do with its items. */
export interface RecordType {
  id: string;
  name: string;
  icon: IconKey;
  color: ChipTone;
  has_products: boolean;
  link_contacts: boolean;
  link_companies: boolean;
  link_deals: boolean;
  linked_type_ids: string[];
  position: number;
  stages: TypeStage[];
  levels: Record<Action, Level>;
}
export interface Item {
  id: string;
  record_type_id: string;
  title: string;
  stage_id: string;
  stage_name: string;
  stage_color: ChipTone | null;
  stage_semantic: Semantic;
  /** Since when it needs someone: a message, a comment by a colleague or a to-do that is due (CRM-32). */
  focus_at?: string | null;
  owner_id: string | null;
  owner_name: string | null;
  visible_to_all: boolean;
  custom: Record<string, unknown>;
  amount_in_paise: number | null;
  amount_manual: boolean;
  products_total_in_paise: number;
  products_count: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  can_edit: boolean;
}
export type LinkKind = 'contact' | 'company' | 'deal' | 'item';
export interface ItemLink {
  id: string;
  kind: LinkKind;
  target_id: string;
  name: string;
  detail: string | null;
  type_id: string | null;
  visible: boolean;
}
export interface ItemDetail extends Item {
  can_delete: boolean;
  type: RecordType;
  links: ItemLink[];
}

export const ICONS = {
  file: FileText,
  briefcase: Briefcase,
  wrench: Wrench,
  truck: Truck,
  clipboard: ClipboardList,
  star: Star,
  box: Package,
  calendar: Calendar,
  shield: Shield,
  flag: Flag,
} satisfies Record<string, LucideIcon>;
export type IconKey = keyof typeof ICONS;
export const ICON_LABEL: Record<IconKey, string> = {
  file: 'Document', briefcase: 'Briefcase', wrench: 'Wrench', truck: 'Truck', clipboard: 'Clipboard', star: 'Star', box: 'Box', calendar: 'Calendar', shield: 'Shield', flag: 'Flag',
};
/** The fixed colour tokens a type can have (the same as stage colours). Written out so Tailwind finds each class. */
export const TYPE_COLORS: { key: ChipTone; label: string; bg: string; fg: string }[] = [
  { key: 'info', label: 'Blue', bg: 'bg-info-subtle', fg: 'text-info-strong' },
  { key: 'success', label: 'Green', bg: 'bg-success-subtle', fg: 'text-success-strong' },
  { key: 'warning', label: 'Orange', bg: 'bg-warning-subtle', fg: 'text-warning-strong' },
  { key: 'danger', label: 'Red', bg: 'bg-danger-subtle', fg: 'text-danger-strong' },
  { key: 'ai', label: 'Purple', bg: 'bg-ai-subtle', fg: 'text-ai-text' },
  { key: 'amber', label: 'Amber', bg: 'bg-amber-100', fg: 'text-amber-800' },
  { key: 'neutral', label: 'Grey', bg: 'bg-surface-muted', fg: 'text-ink-700' },
];
export const colorOf = (c: ChipTone) => TYPE_COLORS.find((x) => x.key === c) ?? TYPE_COLORS[0];
export const SEMANTIC_LABEL: Record<Semantic, string> = { open: 'In work', won: 'Success', lost: 'Failure' };
export const LINK_LABEL: Record<LinkKind, string> = { contact: 'Contact', company: 'Company', deal: 'Deal', item: 'Item' };
/** The custom-field and layout key of a type. */
export const typeEntity = (id: string) => `type:${id}` as const;

// One request shared by the sidebar, the deal tab and every list on the page; refreshRecordTypes() reloads after settings change.
let current: RecordType[] | null = null;
let inflight: Promise<RecordType[]> | null = null;
const listeners = new Set<(t: RecordType[]) => void>();

function load(): Promise<RecordType[]> {
  inflight ??= api<{ types: RecordType[] }>('/record-types')
    .then((r) => {
      current = r.types;
      listeners.forEach((l) => l(r.types));
      return r.types;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function refreshRecordTypes() {
  return load();
}

/** The record types the person may read, or null while loading. */
export function useRecordTypes(): RecordType[] | null {
  const [t, setT] = useState<RecordType[] | null>(current);
  useEffect(() => {
    listeners.add(setT);
    void load().catch(() => {});
    return () => {
      listeners.delete(setT);
    };
  }, []);
  return t;
}
