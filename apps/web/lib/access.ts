'use client';

import { useEffect, useState } from 'react';
import { api } from './api';

export type Entity = 'lead' | 'deal' | 'contact' | 'company' | 'quote' | 'invoice';
export type Action = 'read' | 'add' | 'edit' | 'delete' | 'export' | 'import';
/** Set for some kinds of record only: moving to another stage, managing its automation, and editing as an observer (all but quotes). */
export type Switch = 'move' | 'automation' | 'observer';
export type StageAction = 'read' | 'edit' | 'delete' | 'move' | 'enter';
export type Level = 'none' | 'own' | 'shared' | 'all';

/** What the signed-in person's roles allow (ADM-05). The server checks every request again; this only hides what cannot be used. */
export interface Access {
  role: 'owner' | 'admin' | 'member';
  levels: Record<Entity, Record<Action, Level> & Partial<Record<Switch, Level>>>;
  rights: Record<string, boolean>;
}

export const ENTITY_LABEL: Record<Entity, string> = { lead: 'Leads', deal: 'Deals', contact: 'Contacts', company: 'Companies', quote: 'Quotes', invoice: 'Invoices' };
export const ACTION_LABEL: Record<Action, string> = { read: 'View', add: 'Add', edit: 'Edit', delete: 'Delete', export: 'Export', import: 'Import' };
export const LEVEL_LABEL: Record<Level, string> = { none: 'No access', own: 'Own records', shared: 'Own and shared', all: 'All records' };

// One request shared by every component on the page; refreshAccess() reloads it after roles change.
let current: Access | null = null;
let inflight: Promise<Access> | null = null;
const listeners = new Set<(a: Access) => void>();

function load(): Promise<Access> {
  inflight ??= api<Access>('/access/me')
    .then((a) => {
      current = a;
      listeners.forEach((l) => l(a));
      return a;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function refreshAccess() {
  return load();
}

/** What the person may do, or null while it loads (treat null as "allowed" so screens do not flash empty). */
export function useAccess(): Access | null {
  const [a, setA] = useState<Access | null>(current);
  useEffect(() => {
    listeners.add(setA);
    // The first screen that needs it asks; a role change is picked up on the next page load.
    void load().catch(() => {});
    return () => {
      listeners.delete(setA);
    };
  }, []);
  return a;
}

/** Whether the person may do this at all (some records or all of them). */
export function can(a: Access | null, entity: Entity, action: Action | Switch): boolean {
  return !a || a.levels[entity][action] !== 'none';
}

/** Whether the person has a yes-or-no right such as changing pipelines. */
export function hasRight(a: Access | null, right: string): boolean {
  return !a || a.rights[right] === true;
}
