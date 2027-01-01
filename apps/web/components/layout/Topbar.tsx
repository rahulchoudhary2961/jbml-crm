'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Bell, Search, Sparkles } from 'lucide-react';
import { Avatar, Button } from '@/components/ui';
import { TimerPill } from '@/components/tasks/TimerPill';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { markNotificationsRead, useLive } from '@/lib/live';
import { isAdmin, signOut, switchCompany, useMe } from '@/lib/session';

interface Hit {
  type: string;
  id: string;
  title: string;
  subtitle: string | null;
  link: string;
}
const TYPE_LABEL: Record<string, string> = {
  person: 'Person',
  lead: 'Lead',
  contact: 'Contact',
  company: 'Company',
  deal: 'Deal',
  task: 'Task',
  invoice: 'Invoice',
  quote: 'Quote',
  message: 'Message',
};

function ago(iso: string): string {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  return h < 24 ? `${h} h ago` : new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' });
}

/** Top bar: global search (Ctrl K, COL-13), notifications (COL-12), profile menu. */
export function Topbar() {
  const router = useRouter();
  const searchRef = useRef<HTMLInputElement>(null);
  const me = useMe();
  const guest = me?.role === 'guest';
  const live = useLive();
  const [menu, setMenu] = useState<'profile' | 'bell' | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [active, setActive] = useState(0);
  const searchBox = useRef<HTMLDivElement>(null);

  // Ctrl K (or Cmd K) focuses search from anywhere; Escape closes menus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
      if (e.key === 'Escape') {
        setMenu(null);
        setHits(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Close menus and results when clicking elsewhere.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null);
      if (!searchBox.current?.contains(e.target as Node)) setHits(null);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  // Search as you type (debounced).
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return;
    const t = setTimeout(() => {
      api<{ results: Hit[] }>(`/search?q=${encodeURIComponent(term)}`)
        .then((r) => {
          setHits(r.results);
          setActive(0);
        })
        .catch(() => setHits([]));
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  const go = (hit: Hit) => {
    setHits(null);
    setQ('');
    router.push(hit.link);
  };

  return (
    <header className="relative z-20 flex h-topbar shrink-0 items-center gap-3 border-b border-line bg-surface px-4">
      {!guest && <div ref={searchBox} className="relative w-full min-w-0 max-w-96">
        <div className="flex h-9 items-center gap-2 rounded-md border border-line bg-surface-subtle px-3 focus-within:ring">
          <Search aria-hidden="true" size={16} className="shrink-0 text-ink-500" />
          <label htmlFor="global-search" className="sr-only">
            Search people, leads, contacts, deals, tasks, invoices and messages
          </label>
          <input
            ref={searchRef}
            id="global-search"
            type="search"
            role="combobox"
            aria-expanded={!!hits}
            aria-controls="search-results"
            autoComplete="off"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              if (e.target.value.trim().length < 2) setHits(null);
            }}
            onKeyDown={(e) => {
              if (!hits?.length) return;
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => (a + 1) % hits.length);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => (a - 1 + hits.length) % hits.length);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                go(hits[active]);
              }
            }}
            placeholder="Search people, deals, tasks and more"
            className="min-w-0 flex-1 border-0 bg-transparent p-0 text-base outline-none placeholder:text-ink-placeholder"
          />
          <kbd className="hidden shrink-0 rounded-sm border border-line bg-surface px-1 text-xs text-ink-500 md:inline">Ctrl K</kbd>
        </div>
        {hits && (
          <ul id="search-results" role="listbox" className="absolute left-0 right-0 top-10 max-h-96 overflow-y-auto rounded-lg border border-line bg-surface py-1 shadow-sm">
            {hits.length === 0 ? (
              <li className="px-3 py-2 text-base text-ink-500">Nothing found for “{q.trim()}”.</li>
            ) : (
              hits.map((h, i) => (
                <li key={`${h.type}-${h.id}`} role="option" aria-selected={i === active}>
                  <button
                    type="button"
                    onMouseEnter={() => setActive(i)}
                    onClick={() => go(h)}
                    className={cn('flex w-full items-center gap-2 px-3 py-2 text-left', i === active && 'bg-surface-subtle')}
                  >
                    <span className="w-16 shrink-0 text-xs font-medium uppercase text-ink-500">{TYPE_LABEL[h.type] ?? h.type}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base">{h.title}</span>
                      {h.subtitle && <span className="block truncate text-xs text-ink-500">{h.subtitle}</span>}
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
        )}
      </div>}

      <div className="ml-auto flex items-center gap-2" ref={menuRef}>
        <TimerPill />
        {/* No room for it on a phone, and it does nothing yet. */}
        {!guest && <span className="hidden md:block">
          <Button variant="secondary" disabled title="The AI assistant comes in a later release" leadingIcon={<Sparkles size={16} className="text-ai" />}>
            Ask AI
          </Button>
        </span>}

        <div className="relative">
          <Button
            variant="secondary"
            aria-label={`Notifications${live.unreadNotifications ? `, ${live.unreadNotifications} unread` : ''}`}
            aria-haspopup="menu"
            aria-expanded={menu === 'bell'}
            leadingIcon={<Bell size={16} />}
            className="px-2"
            onClick={() => setMenu(menu === 'bell' ? null : 'bell')}
          />
          {live.unreadNotifications > 0 && (
            <span aria-hidden="true" className="pointer-events-none absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-2xs font-semibold text-white">
              {live.unreadNotifications > 99 ? '99+' : live.unreadNotifications}
            </span>
          )}
          {menu === 'bell' && (
            <div role="menu" className="absolute right-0 top-10 flex w-80 flex-col rounded-lg border border-line bg-surface shadow-sm">
              <div className="flex items-center justify-between border-b border-line px-3 py-2">
                <p className="font-semibold">Notifications</p>
                {live.unreadNotifications > 0 && (
                  <button type="button" className="text-sm text-primary hover:underline" onClick={() => void markNotificationsRead()}>
                    Mark all read
                  </button>
                )}
              </div>
              <ul className="max-h-96 overflow-y-auto">
                {live.notifications.length === 0 ? (
                  <li className="px-3 py-4 text-base text-ink-500">You&apos;re all caught up.</li>
                ) : (
                  live.notifications.map((n) => (
                    <li key={n.id}>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenu(null);
                          if (!n.read_at) void markNotificationsRead([n.id]);
                          if (n.link) router.push(n.link);
                        }}
                        className={cn('flex w-full gap-2 border-b border-line px-3 py-2 text-left hover:bg-surface-subtle', !n.read_at && 'bg-info-faint')}
                      >
                        {!n.read_at && <span aria-label="Unread" className="mt-2 h-2 w-2 shrink-0 rounded-full bg-primary" />}
                        <span className="min-w-0 flex-1">
                          <span className="block text-base">{n.title}</span>
                          <span className="text-xs text-ink-500">{ago(n.created_at)}</span>
                        </span>
                      </button>
                    </li>
                  ))
                )}
              </ul>
            </div>
          )}
        </div>

        <div className="relative">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={menu === 'profile'}
            onClick={() => setMenu(menu === 'profile' ? null : 'profile')}
            className="rounded-full focus-visible:outline-none focus-visible:ring"
          >
            <Avatar initials={me?.user.initials ?? '…'} label={me ? `${me.user.name}, profile menu` : 'Profile menu'} />
          </button>
          {menu === 'profile' && me && (
            <div role="menu" className="absolute right-0 top-10 flex w-64 flex-col rounded-lg border border-line bg-surface p-2 shadow-sm">
              <div className="border-b border-line px-2 pb-2">
                <p className="text-md font-semibold">{me.user.name}</p>
                <p className="truncate text-sm text-ink-500">{me.user.email}</p>
                <p className="mt-1 text-sm text-ink-700">
                  {me.company.name} · <span className="capitalize">{me.role}</span>
                </p>
              </div>
              {me.companies.length > 1 && (
                <div className="border-b border-line py-1">
                  <p className="px-2 py-1 text-xs font-medium uppercase text-ink-500">Switch company</p>
                  {me.companies
                    .filter((c) => c.id !== me.company.id)
                    .map((c) => (
                      <button key={c.id} role="menuitem" type="button" onClick={() => switchCompany(c.id)} className="w-full rounded px-2 py-1 text-left text-base hover:bg-surface-subtle">
                        {c.name}
                      </button>
                    ))}
                </div>
              )}
              <div className="flex flex-col py-1">
                {!guest && <><Link role="menuitem" href="/settings/team" onClick={() => setMenu(null)} className="rounded px-2 py-1 text-base hover:bg-surface-subtle">
                  {isAdmin(me) ? 'Team and invites' : 'Team'}
                </Link>
                <Link role="menuitem" href="/settings" onClick={() => setMenu(null)} className="rounded px-2 py-1 text-base hover:bg-surface-subtle">
                  Settings
                </Link></>}
                <button role="menuitem" type="button" onClick={() => void signOut()} className="rounded px-2 py-1 text-left text-base text-danger-text hover:bg-surface-subtle">
                  Sign out
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
