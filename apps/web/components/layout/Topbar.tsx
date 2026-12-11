'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Bell, Search, Sparkles } from 'lucide-react';
import { Avatar, Button } from '@/components/ui';
import { isAdmin, signOut, switchCompany, useMe } from '@/lib/session';

/** Top bar: search (Ctrl K), Ask AI, notifications, profile menu. 56px including its border. */
export function Topbar() {
  const searchRef = useRef<HTMLInputElement>(null);
  const me = useMe();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // Ctrl K (or Cmd K) focuses search from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Close the profile menu when clicking elsewhere.
  useEffect(() => {
    if (!menuOpen) return;
    const onClick = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [menuOpen]);

  return (
    <header className="flex h-topbar shrink-0 items-center gap-3 border-b border-line bg-surface px-4">
      <div className="flex h-9 w-full max-w-96 items-center gap-2 rounded-md border border-line bg-surface-subtle px-3 focus-within:ring">
        <Search aria-hidden="true" size={16} className="shrink-0 text-ink-500" />
        <label htmlFor="global-search" className="sr-only">
          Search people, deals, tasks and files
        </label>
        <input
          ref={searchRef}
          id="global-search"
          type="search"
          placeholder="Search people, deals, tasks and files"
          className="min-w-0 flex-1 border-0 bg-transparent p-0 text-base outline-none placeholder:text-ink-placeholder"
        />
        <kbd className="hidden shrink-0 rounded-sm border border-line bg-surface px-1 text-xs text-ink-500 md:inline">
          Ctrl K
        </kbd>
      </div>

      <div className="ml-auto flex items-center gap-2">
        <Button
          variant="secondary"
          disabled
          title="The AI assistant comes in a later release"
          leadingIcon={<Sparkles size={16} className="text-ai" />}
        >
          Ask AI
        </Button>
        <Button variant="secondary" aria-label="Notifications" leadingIcon={<Bell size={16} />} className="px-2" />

        <div className="relative" ref={menuRef}>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}
            className="rounded-full focus-visible:outline-none focus-visible:ring"
          >
            <Avatar initials={me?.user.initials ?? '…'} label={me ? `${me.user.name}, profile menu` : 'Profile menu'} />
          </button>
          {menuOpen && me && (
            <div
              role="menu"
              className="absolute right-0 top-10 z-10 flex w-64 flex-col rounded-lg border border-line bg-surface p-2 shadow-sm"
            >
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
                      <button
                        key={c.id}
                        role="menuitem"
                        type="button"
                        onClick={() => switchCompany(c.id)}
                        className="w-full rounded px-2 py-1 text-left text-base hover:bg-surface-hover"
                      >
                        {c.name}
                      </button>
                    ))}
                </div>
              )}
              <div className="flex flex-col py-1">
                <Link role="menuitem" href="/settings/team" onClick={() => setMenuOpen(false)} className="rounded px-2 py-1 text-base hover:bg-surface-hover">
                  {isAdmin(me) ? 'Team and invites' : 'Team'}
                </Link>
                <Link role="menuitem" href="/settings/billing" onClick={() => setMenuOpen(false)} className="rounded px-2 py-1 text-base hover:bg-surface-hover">
                  Billing and plan
                </Link>
                <button
                  role="menuitem"
                  type="button"
                  onClick={() => void signOut()}
                  className="rounded px-2 py-1 text-left text-base text-danger-text hover:bg-surface-hover"
                >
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
