'use client';

import { useEffect, useState } from 'react';
import { api } from './api';

export interface Notification {
  id: string;
  actor_id: string | null;
  type: string;
  title: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
}
export interface Live {
  notifications: Notification[];
  unreadNotifications: number;
  unreadChats: number;
  /** New messages and changes in the person's tasks, without the muted ones. */
  unreadTasks: number;
}

// One poll shared by the top bar and sidebar. Real-time push (Socket.IO) replaces it later.
const POLL_MS = 20000;
let state: Live = { notifications: [], unreadNotifications: 0, unreadChats: 0, unreadTasks: 0 };
const listeners = new Set<(s: Live) => void>();
let timer: ReturnType<typeof setInterval> | null = null;

export async function refreshLive() {
  try {
    const [n, c, t] = await Promise.all([
      api<{ notifications: Notification[]; unread: number }>('/notifications'),
      api<{ unread_total: number }>('/chats'),
      api<{ unread_total: number }>('/task-chats/counter'),
    ]);
    state = { notifications: n.notifications, unreadNotifications: n.unread, unreadChats: c.unread_total, unreadTasks: t.unread_total };
    listeners.forEach((l) => l(state));
  } catch {
    // Signed out or offline: keep the last values.
  }
}

/** Unread notifications and chats, refreshed every 20 seconds while any component uses it. */
export function useLive(): Live {
  const [s, setS] = useState<Live>(state);
  useEffect(() => {
    listeners.add(setS);
    if (!timer) {
      void refreshLive();
      timer = setInterval(() => void refreshLive(), POLL_MS);
    }
    return () => {
      listeners.delete(setS);
      if (listeners.size === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, []);
  return s;
}

export async function markNotificationsRead(ids?: string[]) {
  await api('/notifications/read', { method: 'POST', body: { ids } });
  await refreshLive();
}
