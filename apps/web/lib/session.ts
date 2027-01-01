'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { api, clearSession } from './api';

export interface Me {
  user: { id: string; email: string; name: string; initials: string; has_name: boolean };
  company: { id: string; name: string; plan: string; plan_label: string };
  /** A guest is someone from outside who is in one or more projects and sees nothing else (COL-10). */
  role: 'owner' | 'admin' | 'member' | 'guest';
  companies: { id: string; name: string; role: string }[];
  seats: { used: number; pending: number; seat_limit: number; admins: number; admin_limit: number; free: number } | null;
}

// One request shared by every component on the page; refreshMe() reloads it.
let current: Me | null = null;
let inflight: Promise<Me> | null = null;
const listeners = new Set<(me: Me) => void>();

function load(): Promise<Me> {
  inflight ??= api<Me>('/me')
    .then((me) => {
      current = me;
      listeners.forEach((l) => l(me));
      return me;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function refreshMe() {
  return load();
}

const subscribe = (changed: () => void) => {
  listeners.add(changed);
  return () => {
    listeners.delete(changed);
  };
};

/** The signed-in person and their company, or null while loading. */
export function useMe(): Me | null {
  // The server renders without anyone signed in, so the first client render must too, even when the answer is already here.
  const me = useSyncExternalStore(subscribe, () => current, () => null);
  useEffect(() => {
    if (!current) void load().catch(() => {});
  }, []);
  return me;
}

/** Opens another company the person belongs to. */
export function switchCompany(tenantId: string) {
  localStorage.setItem('tenantId', tenantId);
  current = null;
  // A full page load so no screen keeps the previous company's data.
  window.location.replace('/tasks');
}

export async function signOut() {
  try {
    const token = localStorage.getItem('token');
    if (token) await fetch('/api/auth/signout', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
  } finally {
    clearSession();
    current = null;
    window.location.replace('/signin');
  }
}

/** Whether the signed-in person is a guest of some projects; false while that is not known. */
export const useGuest = () => useMe()?.role === 'guest';
export const isAdmin = (me: Me | null) => me?.role === 'owner' || me?.role === 'admin';
